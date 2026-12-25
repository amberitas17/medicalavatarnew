// Experimental optical pulse estimate. These signal-quality heuristics need
// validation on real devices. A rejected signal says nothing about health.
export interface PulseSample { t: number; red: number; green: number }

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
  return { kind: 'covered', sample: { t, red: red / count, green: green / count } } as const;
}

export function fingertip(pixels: Uint8ClampedArray, t: number): PulseSample | null {
  return inspectFrame(pixels, t).sample ?? null;
}

// Fit periodic changes to actual frame times, allowing for uneven camera FPS.
function peak(samples: PulseSample[], channel: 'green' | 'red') {
  const n = samples.length;
  if (n < 120 || samples[n - 1].t - samples[0].t < 9.6) return null;
  const mean = samples.reduce((sum, s) => sum + s[channel], 0) / n;
  if (mean < 5 || mean > 252) return null;
  // Remove slow exposure drift with a centered, time-based local baseline.
  // Retain the raw motion guard so large shifts cannot become plausible beats.
  if (samples.some(s => Math.abs(s[channel] - mean) > mean * 0.3)) return null;
  let left = 0, right = 0, sum = 0;
  const x = samples.map(s => {
    while (right < n && samples[right].t <= s.t + 0.75) sum += samples[right++][channel];
    while (samples[left].t < s.t - 0.75) sum -= samples[left++][channel];
    return s[channel] - sum / (right - left);
  });
  const energy = x.reduce((sum, v) => sum + v * v, 0);
  const rms = Math.sqrt(energy / n);
  if (rms < 0.12 || rms > mean * 0.12 || x.some(v => Math.abs(v) > 5 * rms)) return null;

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
    power[bpm] = 2 * (sin * sin + cos * cos) / (energy * n);
    if (!best || power[bpm] > power[best]) best = bpm;
  }
  if (best < 40 || best > 190 || power[best] < 0.38) return null;
  if (power.some((p, bpm) => Math.abs(bpm - best) > 8 && p > power[best] * 0.55)) return null;
  return best;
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
    const green = peak(part, 'green');
    const red = peak(part, 'red');
    if (green && red && Math.abs(green - red) > 5) {
      return { error: 'The color signals disagreed. Rest your hand on a table and try again.' };
    }
    const rate = green ?? red;
    if (!rate) return { error: 'No clear pulse pattern. Use lighter pressure and steady lighting, or count manually.' };
    rates.push(rate);
  }
  if (Math.max(...rates) - Math.min(...rates) > 8) {
    return { error: 'The three estimates varied too much. Verify your pulse manually.' };
  }
  return { bpm: rates.sort((a, b) => a - b)[1] };
}
