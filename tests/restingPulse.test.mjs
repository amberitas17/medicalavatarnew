// Run with Node 22.18+ using node --test tests/restingPulse.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAlerts, restingPulseAlert } from '../src/services/cardioIntelligence.ts';

test('adult resting limits include 60 and 100', () => {
  assert.equal(restingPulseAlert(59, 18).id, 'hr-low');
  assert.equal(restingPulseAlert(60, 18), null);
  assert.equal(restingPulseAlert(100, 45), null);
  assert.equal(restingPulseAlert(101, 45).id, 'hr-high');
  assert.equal(restingPulseAlert(140, 45).severity, 'critical');
});

test('ignore missing pulse, invalid values and known minors', () => {
  for (const value of [0, -1, NaN, Infinity, undefined]) {
    assert.equal(restingPulseAlert(value, 30), null);
  }
  assert.equal(restingPulseAlert(110, 17), null);
});

test('activity averages do not trigger resting alerts and missing oxygen is ignored', () => {
  const activity = { bpm: 155, restingHr: 0, systolic: 0, diastolic: 0, spo2: 0 };
  assert.deepEqual(detectAlerts(activity, 30), []);
  assert.deepEqual(detectAlerts({ ...activity, restingHr: 55 }, 30).map(a => a.id), ['hr-low']);
  assert.deepEqual(detectAlerts({ ...activity, spo2: 90 }, 30).map(a => a.id), ['spo2-crit']);
});
