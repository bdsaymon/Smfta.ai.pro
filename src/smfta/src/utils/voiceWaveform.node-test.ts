import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WAVEFORM_BAR_COUNT,
  WAVEFORM_IDLE_LEVEL,
  computeVoiceEnergy,
  shiftWaveformHistory,
} from './voiceWaveform';

test('computeVoiceEnergy returns the idle level for silence or missing buffers', () => {
  const silence = new Uint8Array(128).fill(128);
  assert.equal(
    computeVoiceEnergy(silence, new Uint8Array(64)),
    WAVEFORM_IDLE_LEVEL
  );
  assert.equal(computeVoiceEnergy(null, null), WAVEFORM_IDLE_LEVEL);
  assert.equal(
    computeVoiceEnergy(new Uint8Array(0), new Uint8Array(0)),
    WAVEFORM_IDLE_LEVEL
  );
});

test('computeVoiceEnergy rises clearly above idle for loud speech-like input', () => {
  const loud = new Uint8Array(128);
  for (let i = 0; i < loud.length; i += 1) {
    loud[i] = i % 2 === 0 ? 0 : 255;
  }
  const freq = new Uint8Array(64).fill(200);
  const energy = computeVoiceEnergy(loud, freq);
  assert.ok(energy > 0.5, `expected loud speech energy > 0.5, got ${energy}`);
  assert.ok(energy <= 1);
});

test('shiftWaveformHistory keeps the bar count, scrolls right-to-left, and smooths attack', () => {
  const prev = Array.from({ length: WAVEFORM_BAR_COUNT }, () => WAVEFORM_IDLE_LEVEL);
  const next = shiftWaveformHistory(prev, 1);
  assert.equal(next.length, WAVEFORM_BAR_COUNT);
  // Fast attack: the newest (last) bar jumps most of the way toward full level.
  assert.ok(next[WAVEFORM_BAR_COUNT - 1]! > 0.7);
  // History shifts: the first bar is still the old idle value.
  assert.equal(next[0], WAVEFORM_IDLE_LEVEL);

  // Wrong-length input resets to a clean idle history instead of breaking.
  const reset = shiftWaveformHistory([0.9, 0.9], 0.5);
  assert.equal(reset.length, WAVEFORM_BAR_COUNT);
  assert.ok(reset[WAVEFORM_BAR_COUNT - 1]! < 0.5);
});
