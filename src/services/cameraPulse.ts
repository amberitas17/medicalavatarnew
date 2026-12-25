// Experimental optical pulse estimate. These signal-quality heuristics need
// validation on real devices. A rejected signal says nothing about health.
export interface PulseSample { t: number; red: number; green: number }

export function fingertip(pixels: Uint8ClampedArray, t: number): PulseSample | null {
  let red = 0, green = 0, covered = 0;
  const count = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    if (r > 55 && r > g * 1.35 && r > b * 1.35) covered++;
    red += r;
    green += g;
  }
  return count && covered >= count * 0.9 ? { t, red: red / count, green: green / count } : null;
}

// Fit periodic changes to actual frame times, allowing for uneven camera FPS.
function peak(samples: PulseSample[], channel: 'green' | 'red') {
  const n = samples.length;
  if (n < 120 || samples[n - 1].t - samples[0].t < 9.6) return null;
  const mean = samples.reduce((sum, s) => sum + s[channel], 0) / n;
  if (mean < 5 || mean > 252) return null;
  const x = samples.map(s => s[channel] - mean);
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

export function estimatePulse(samples: PulseSample[]): number | null {
  if (!samples.length || samples.some((s, i) => i > 0 &&
    (s.t <= samples[i - 1].t || s.t - samples[i - 1].t > 0.25))) return null;
  const rates: number[] = [];
  for (const start of [0, 10, 20]) {
    const part = samples.filter(s => s.t - samples[0].t >= start && s.t - samples[0].t < start + 10);
    const green = peak(part, 'green');
    const red = peak(part, 'red');
    if (green && red && Math.abs(green - red) > 5) return null;
    const rate = green ?? red;
    if (!rate) return null;
    rates.push(rate);
  }
  if (Math.max(...rates) - Math.min(...rates) > 8) return null;
  return rates.sort((a, b) => a - b)[1];
}
