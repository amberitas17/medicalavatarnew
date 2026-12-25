// Experimental optical pulse estimate. These signal-quality heuristics need
// validation on real devices. A rejected signal says nothing about health.
export interface PulseSample { t: number; red: number; green: number; blue?: number }

export function inspectFrame(pixels: Uint8ClampedArray, t: number) {
  let red = 0, green = 0, blue = 0, covered = 0;
  const count = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    if (r > 55 && r > g * 1.35 && r > b * 1.35) covered++;
    red += r;
    green += g;
    blue += b;
  }
  // Classify the same region used for the signal. A single shadowed pixel
  // must not decide whether the whole camera image is dark.
  const brightness = count ? Math.max(red, green, blue) / count : 0;
  if (brightness < 2) return { kind: 'blank' } as const;
  if (brightness < 55) return { kind: 'dim' } as const;
  if (covered < count * 0.9) return { kind: 'uncovered' } as const;
  return { kind: 'covered', sample: { t, red: red / count, green: green / count, blue: blue / count } } as const;
}

export function fingertip(pixels: Uint8ClampedArray, t: number): PulseSample | null {
  return inspectFrame(pixels, t).sample ?? null;
}

const channels = ['red', 'green', 'blue'] as const;
type Channel = typeof channels[number];
type Trace = { channel: Channel; values: number[]; score: number; rate: number };

// Estimate exposure drift in time units, then adapt smoothing to the amount
// of high-frequency noise. Keep the raw amplitude and movement checks.
function trace(samples: PulseSample[], channel: Channel): Trace | null {
  const n = samples.length;
  const data = samples.map(s => s[channel] ?? 0);
  const mean = data.reduce((a, b) => a + b, 0) / n;
  if (mean < 5 || mean > 252 || data.some(v => Math.abs(v - mean) > mean * 0.3)) return null;
  let left = 0, right = 0, sum = 0;
  const raw = samples.map((s, i) => {
    while (right < n && samples[right].t <= s.t + 0.75) sum += data[right++];
    while (samples[left].t < s.t - 0.75) sum -= data[left++];
    return data[i] - sum / (right - left);
  });
  const energy = raw.reduce((sum, v) => sum + v * v, 0);
  const rms = Math.sqrt(energy / n);
  if (rms < 0.12 || rms > mean * 0.12 || raw.some(v => Math.abs(v) > 5 * rms)) return null;
  const jitter = raw.reduce((total, v, i) => i ? total + (v - raw[i-1]) ** 2 : total, 0);
  const smooth = Math.min(0.45, Math.max(0, jitter / energy - 0.25));
  const x = raw.map((v, i) => i && i < n - 1 && samples[i+1].t - samples[i-1].t < 0.16
    ? v + smooth * ((raw[i-1] + raw[i+1]) / 2 - v) : v);
  const filteredEnergy = x.reduce((sum, v) => sum + v * v, 0);
  if (filteredEnergy < n * 0.12 ** 2) return null;
  const power: number[] = [];
  let best = 0;
  for (let bpm = 30; bpm <= 210; bpm++) {
    let sin = 0, cos = 0;
    const omega = 2 * Math.PI * bpm / 60;
    for (let i = 0; i < n; i++) {
      const phase = omega * (samples[i].t - samples[0].t);
      sin += x[i] * Math.sin(phase);
      cos += x[i] * Math.cos(phase);
    }
    power[bpm] = 2 * (sin * sin + cos * cos) / (filteredEnergy * n);
    if (!best || power[bpm] > power[best]) best = bpm;
  }
  const resolution = Math.max(8, 60 / (samples[n - 1].t - samples[0].t));
  const ambiguous = power.some((p, bpm) => Math.abs(bpm - best) > resolution && p > power[best] * 0.55);
  const score = best < 40 || best > 190 || ambiguous ? 0 : power[best];
  return { channel, values: x, score, rate: best };
}

function strongest(samples: PulseSample[]) {
  const candidates = channels.map(c => trace(samples, c)).filter((v): v is Trace => v !== null)
    .sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const conflict = candidates.some(c => c.score >= 0.38 && Math.abs(c.rate - best.rate) > 5);
  return { best, conflict };
}

export interface PulseFeedback {
  quality: 'Poor' | 'Fair' | 'Good';
  channel?: Channel;
  points: string;
  hint: string;
}

// A short window controls acquisition only. Never report its rate as a result.
export function pulseFeedback(samples: PulseSample[]): PulseFeedback {
  const poor = (hint: string): PulseFeedback => ({ quality: 'Poor', points: '', hint });
  if (samples.length < 2) return poor('Waiting for a covered lens.');
  const end = samples[samples.length - 1].t;
  const part = samples.filter(s => end - s.t <= 5);
  const span = end - part[0].t;
  if (span < 1) return poor('Hold still while the camera adjusts.');
  if (part.length < span * 12) return poor('Too few frames. Close other camera apps.');
  const { best, conflict } = strongest(part);
  if (!best) return poor('No usable variation. Ease finger pressure or try another lens.');
  const scale = Math.max(0.5, ...best.values.map(Math.abs));
  const points = best.values.map((v, i) =>
    `${(300 * (part[i].t - part[0].t) / span).toFixed(1)},${(36 - v * 31 / scale).toFixed(1)}`).join(' ');
  const quality = conflict || best.score < 0.25 ? 'Poor'
    : span >= 4 && best.score >= 0.38 ? 'Good' : 'Fair';
  return { quality, channel: best.channel, points,
    hint: quality === 'Good' ? 'Keep your hand still.' : conflict ? 'Color signals disagree. Steady your hand.'
      : 'Rest your hand on a table and cover the lens lightly.' };
}

type Analysis = { bpm: number } | { error: string };

export function analyzePulse(samples: PulseSample[]): Analysis {
  if (!samples.length || samples.some((s, i) => i > 0 &&
    (s.t <= samples[i - 1].t || s.t - samples[i - 1].t > 0.25))) return { error: 'Camera frames were interrupted. Keep this page visible.' };
  const rates: number[] = [];
  for (const start of [0, 10, 20]) {
    const part = samples.filter(s => s.t - samples[0].t >= start && s.t - samples[0].t < start + 10);
    if (part.length < 120 || part[part.length - 1].t - part[0].t < 9.6) {
      return { error: 'Too few camera frames. Close other camera apps or use the manual check.' };
    }
    const { best, conflict } = strongest(part);
    if (conflict) return { error: 'The color signals disagreed. Rest your hand on a table and try again.' };
    if (!best || best.score < 0.38) return { error: 'No clear pulse pattern. Try another lens or count manually.' };
    const rate = best.rate;
    rates.push(rate);
  }
  if (Math.max(...rates) - Math.min(...rates) > 8) {
    return { error: 'The three estimates varied too much. Verify your pulse manually.' };
  }
  return { bpm: rates.sort((a, b) => a - b)[1] };
}
