import { describe, expect, it } from 'vitest';

import {
  durationMsFromSampleCount,
  encodeBase64,
  encodePcm16Wav,
  encodePcm16WavBase64,
  isRecordingLongEnough,
  measurePcmLoudness,
  resampleToPcm16,
} from './audio-capture';

describe('voice audio pure functions', () => {
  it('resamples 48 kHz mono input to 16 kHz PCM', () => {
    const input = new Float32Array([0, 0, 0, 0.5, 0, 0]);
    const output = resampleToPcm16(input, 48_000);

    expect(output).toHaveLength(2);
    expect(output[0]).toBe(0);
    expect(output[1]).toBe(16_384);
  });

  it('writes a PCM RIFF header with the correct byte fields', () => {
    const wav = encodePcm16Wav(new Int16Array([1, -2]), 16_000, 1);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(40);
    expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(4);
  });

  it('calculates duration and rejects only recordings below 0.4 seconds', () => {
    expect(durationMsFromSampleCount(6_400)).toBe(400);
    expect(isRecordingLongEnough(399.99)).toBe(false);
    expect(isRecordingLongEnough(400)).toBe(true);
  });

  it('measures final Int16 PCM loudness in dBFS', () => {
    expect(measurePcmLoudness(new Int16Array([0, 0]))).toEqual({
      rmsDbfs: Number.NEGATIVE_INFINITY,
      peakDbfs: Number.NEGATIVE_INFINITY,
    });
    expect(measurePcmLoudness(new Int16Array([Math.round(0x8000 * 10 ** (-70 / 20))]))).toEqual(
      expect.objectContaining({ rmsDbfs: expect.closeTo(-70, 0.1), peakDbfs: expect.closeTo(-70, 0.1) }),
    );
    expect(measurePcmLoudness(new Int16Array([Math.round(0x8000 * 10 ** (-25 / 20))]))).toEqual(
      expect.objectContaining({ rmsDbfs: expect.closeTo(-25, 0.1), peakDbfs: expect.closeTo(-25, 0.1) }),
    );
  });


  it('encodes WAV bytes as base64', () => {
    const pcm = new Int16Array([0]);
    const base64 = encodePcm16WavBase64(pcm);
    expect(base64).toBe(encodeBase64(encodePcm16Wav(pcm)));
    expect(base64.startsWith('UklGR')).toBe(true);
  });
});
