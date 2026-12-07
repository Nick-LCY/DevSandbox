import { describe, expect, it } from 'vitest';

import {
  durationMsFromSampleCount,
  encodeBase64,
  encodePcm16Wav,
  encodePcm16WavBase64,
  isRecordingLongEnough,
  measurePcmLoudness,
  Pcm16Resampler,
  resampleToPcm16,
} from './audio-capture';

function resampleInChunks(
  input: Float32Array,
  inputSampleRate: number,
  chunkSize: number,
): Int16Array {
  const resampler = new Pcm16Resampler(inputSampleRate);
  const parts: Int16Array[] = [];
  for (let offset = 0; offset < input.length; offset += chunkSize) {
    parts.push(resampler.process(input.subarray(offset, offset + chunkSize)));
  }
  parts.push(resampler.flush());
  const output = new Int16Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

describe('voice audio pure functions', () => {
  it('resamples 48 kHz mono input to 16 kHz PCM', () => {
    const input = new Float32Array([0, 0, 0, 0.5, 0, 0]);
    const output = resampleToPcm16(input, 48_000);

    expect(output).toHaveLength(2);
    expect(output[0]).toBe(0);
    expect(output[1]).toBe(16_384);
  });

  it('resamples 48 kHz chunks at the target rate without per-chunk rounding', () => {
    const input = new Float32Array(48_000);
    const output = resampleInChunks(input, 48_000, 128);

    expect(output.length).toBeGreaterThanOrEqual(15_999);
    expect(output.length).toBeLessThanOrEqual(16_001);
    expect(output).toHaveLength(16_000);
  });

  it('resamples 44.1 kHz chunks at the target rate', () => {
    const input = new Float32Array(44_100);
    const output = resampleInChunks(input, 44_100, 128);

    expect(output.length).toBeGreaterThanOrEqual(15_999);
    expect(output.length).toBeLessThanOrEqual(16_001);
    expect(output).toHaveLength(16_000);
  });

  it('keeps a 440 Hz sine wave near 440 Hz after resampling', () => {
    const input = new Float32Array(48_000);
    for (let index = 0; index < input.length; index += 1) {
      input[index] = Math.sin((2 * Math.PI * 440 * index) / 48_000);
    }
    const output = resampleInChunks(input, 48_000, 128);
    let positiveCrossings = 0;
    for (let index = 1; index < output.length; index += 1) {
      if (output[index - 1] <= 0 && output[index] > 0) {
        positiveCrossings += 1;
      }
    }

    expect(positiveCrossings).toBeGreaterThanOrEqual(440 * 0.95);
    expect(positiveCrossings).toBeLessThanOrEqual(440 * 1.05);
  });

  it('produces the same sequence when the input is split across chunk boundaries', () => {
    const input = new Float32Array(48_000);
    for (let index = 0; index < input.length; index += 1) {
      input[index] = Math.sin((2 * Math.PI * 311 * index) / 48_000) * 0.8;
    }
    const oneChunk = resampleToPcm16(input, 48_000);
    const manyChunks = resampleInChunks(input, 48_000, 128);
    const commonLength = Math.min(oneChunk.length, manyChunks.length);

    expect(Math.abs(oneChunk.length - manyChunks.length)).toBeLessThanOrEqual(2);
    expect(Array.from(manyChunks.subarray(0, commonLength))).toEqual(
      Array.from(oneChunk.subarray(0, commonLength)),
    );
  });

  it('flushes the final sample after a single input chunk', () => {
    const resampler = new Pcm16Resampler(48_000);
    const processed = resampler.process(new Float32Array([-1, -0.5, 0, 0.5]));
    const tail = resampler.flush();

    expect(Array.from(processed)).toEqual([-32_768]);
    expect(Array.from(tail)).toEqual([16_384]);
    expect(resampler.flush()).toHaveLength(0);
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
