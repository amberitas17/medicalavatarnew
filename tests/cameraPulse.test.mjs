import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimatePulse, fingertip } from '../src/services/cameraPulse.ts';

function signal(bpm) {
  return Array.from({ length: 900 }, (_, i) => {
    const t = i / 30 + 0.002 * Math.sin(i);
    const v = Math.sin(2 * Math.PI * t * bpm / 60);
    return { t, green: 60 + v + 0.2 * Math.cos(i), red: 220 + 2 * v };
  });
}

test('synthetic fingertip signals at uneven frame times, including clipped red', () => {
  for (const bpm of [47, 59, 60, 75, 100, 101, 135, 162]) {
    const samples = signal(bpm);
    assert.equal(estimatePulse(samples), bpm);
    assert.equal(estimatePulse(samples.map(s => ({ ...s, red: 255 }))), bpm);
  }
});

test('reject incomplete, flat, conflicting, interrupted and unstable signals', () => {
  const samples = signal(72);
  const fast = signal(132);
  for (const bad of [[], samples.slice(0, 800), signal(0), signal(32), signal(204),
    samples.filter((_, i) => i < 100 || i > 120),
    samples.map((s, i) => ({ ...s, green: fast[i].green })),
    samples.map((s, i) => i < 300 ? s : fast[i]),
    samples.map((s, i) => ({ ...s, red: 255, green: 60 + Math.sin(i * i) })),
  ]) assert.equal(estimatePulse(bad), null);
});

test('reject dim and uncovered frames', () => {
  const frame = (...rgb) => fingertip(new Uint8ClampedArray([...rgb, 255]), 1);
  assert.equal(frame(10, 3, 2), null);
  assert.equal(frame(120, 110, 90), null);
  assert.deepEqual(frame(210, 60, 35), { t: 1, red: 210, green: 60 });
});
