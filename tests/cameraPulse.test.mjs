import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pulseFeedback, analyzePulse, fingertip, inspectFrame } from '../src/services/cameraPulse.ts';

const estimatePulse = samples => analyzePulse(samples).bpm ?? null;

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
  assert.deepEqual(frame(210, 60, 35), { t: 1, red: 210, green: 60, blue: 35 });
});

test('recover a 15 fps signal during slow exposure drift', () => {
  const gradual = signal(83).filter((_, i) => i % 2 === 0)
    .map(s => ({ ...s, red: 255, green: s.green + 0.6 * s.t }));
  assert.equal(estimatePulse(gradual), 83);
  assert.equal(estimatePulse(gradual.map(s => ({ ...s, green: 60 + 0.6 * s.t }))), null);
});

test('distinguish poor capture from weak and conflicting signals', () => {
  const normal = signal(80);
  assert.match(analyzePulse(normal.filter((_, i) => i % 3 === 0)).error, /Too few/);
  assert.match(analyzePulse(signal(0)).error, /No clear pulse/);
  const other = signal(124);
  assert.match(analyzePulse(normal.map((s, i) => ({ ...s, red: other[i].red }))).error, /disagreed/);
});

test('classify the region even when its first pixel is black', () => {
  const region = new Uint8ClampedArray(32 * 32 * 4);
  assert.equal(inspectFrame(region, 0).kind, 'blank');
  for (let i = 4; i < region.length; i += 4) region[i] = 205;
  assert.equal(inspectFrame(region, 0).kind, 'covered');
  for (let i = 4; i < 200 * 4; i += 4) region[i] = 0;
  assert.equal(inspectFrame(region, 0).kind, 'uncovered');
  region.fill(22);
  assert.equal(inspectFrame(region, 0).kind, 'dim');
});

test('calibration needs sustained signal and renders measured variations only', () => {
  const data = signal(72);
  assert.equal(pulseFeedback(data.slice(0, 80)).quality, 'Fair');
  assert.equal(pulseFeedback(data.slice(0, 150)).quality, 'Good');
  assert.ok(pulseFeedback(data).points.length > 0);
  assert.equal(pulseFeedback(signal(0)).quality, 'Poor');
  assert.equal(pulseFeedback(signal(0)).points, '');
  assert.equal(pulseFeedback(data.filter((_, i) => i % 4 === 0)).quality, 'Poor');
});

test('prefer strongest usable color including blue and reject inconsistent color estimates', () => {
  const blue = signal(91).map(s => ({ ...s, blue: s.green, green: 1, red: 255 }));
  assert.equal(pulseFeedback(blue).channel, 'blue');
  assert.equal(estimatePulse(blue), 91);
  const other = signal(118);
  const mixed = blue.map((s,i) => ({ ...s, green: other[i].green }));
  assert.equal(pulseFeedback(mixed).quality, 'Poor');
  assert.equal(estimatePulse(mixed), null);
});

test('suppress alternating camera noise without accepting a flat input', () => {
  const noisy = signal(82).map((s,i) => ({ ...s, red: 255, green: s.green + (i%2 ? 1.2 : -1.2) }));
  assert.equal(estimatePulse(noisy), 82);
  assert.equal(estimatePulse(noisy.map((s,i) => ({...s, green: 60 + (i%2 ? 1.2 : -1.2)}))), null);
});
