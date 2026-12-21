const TARGET_SAMPLE_RATE = 16_000;
const CHANNEL_COUNT = 1;
const MIN_RECORDING_MS = 400;

export const VOICE_TARGET_SAMPLE_RATE = TARGET_SAMPLE_RATE;
export const VOICE_MIN_RECORDING_MS = MIN_RECORDING_MS;
export const MICROPHONE_ERROR_MESSAGE =
  '无法访问麦克风，这是浏览器或系统权限问题，请允许本页面使用麦克风后重试。';

/**
 * 麦克风**能力**缺失（非安全上下文下浏览器不提供 `getUserMedia`）。
 *
 * 与权限被拒是两回事：权限问题可以授权解决，能力缺失只能换个访问方式
 * （HTTPS 或回环地址）。
 */
export const MICROPHONE_UNAVAILABLE_MESSAGE =
  '当前环境不提供麦克风能力（需 HTTPS 或 localhost），无法录音。';

export interface PcmLoudness {
  rmsDbfs: number;
  peakDbfs: number;
}

function dbfs(value: number): number {
  return value === 0 ? Number.NEGATIVE_INFINITY : 20 * Math.log10(value);
}

/** Measure the final signed 16-bit PCM without retaining or logging the samples. */
export function measurePcmLoudness(pcm: Int16Array): PcmLoudness {
  if (pcm.length === 0) {
    return { rmsDbfs: Number.NEGATIVE_INFINITY, peakDbfs: Number.NEGATIVE_INFINITY };
  }
  let sumSquares = 0;
  let peak = 0;
  for (const sample of pcm) {
    const normalized = Math.abs(sample) / 0x8000;
    sumSquares += normalized * normalized;
    peak = Math.max(peak, normalized);
  }
  return {
    rmsDbfs: dbfs(Math.sqrt(sumSquares / pcm.length)),
    peakDbfs: dbfs(peak),
  };
}

/** Convert a normalized audio sample to signed 16-bit PCM. */
function floatToPcm16(value: number): number {
  const sample = Math.max(-1, Math.min(1, value));
  return sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
}

/**
 * Stateful mono Float32-to-PCM16 resampler.
 *
 * The source position is kept as a fractional phase between calls. Samples
 * that are needed as the right side of the next interpolation are retained
 * until the next chunk arrives; flush() emits the final positions using the
 * last source sample as the clamped right side.
 */
export class Pcm16Resampler {
  private readonly ratio: number;
  private pending = new Float32Array(0);
  private phase = 0;
  private flushed = false;

  constructor(inputSampleRate: number, targetSampleRate = TARGET_SAMPLE_RATE) {
    if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
      throw new RangeError('inputSampleRate must be positive');
    }
    if (!Number.isFinite(targetSampleRate) || targetSampleRate <= 0) {
      throw new RangeError('targetSampleRate must be positive');
    }
    this.ratio = inputSampleRate / targetSampleRate;
  }

  process(input: Float32Array): Int16Array {
    if (this.flushed) {
      throw new Error('Cannot process audio after flush');
    }
    if (input.length === 0) {
      return new Int16Array(0);
    }

    const samples = new Float32Array(this.pending.length + input.length);
    samples.set(this.pending);
    samples.set(input, this.pending.length);

    const output: number[] = [];
    while (this.phase + 1 < samples.length) {
      const left = Math.floor(this.phase);
      const fraction = this.phase - left;
      output.push(floatToPcm16(samples[left] + (samples[left + 1] - samples[left]) * fraction));
      this.phase += this.ratio;
    }

    // Keep the final available sample. It may be the left or right side of an
    // interpolation once the next chunk arrives. Never consume beyond it.
    const consumed = Math.min(Math.floor(this.phase), samples.length - 1);
    if (consumed > 0) {
      this.pending = samples.slice(consumed);
      this.phase -= consumed;
    } else {
      this.pending = samples;
    }
    return Int16Array.from(output);
  }

  flush(): Int16Array {
    if (this.flushed) {
      return new Int16Array(0);
    }
    this.flushed = true;
    if (this.pending.length === 0) {
      return new Int16Array(0);
    }

    const output: number[] = [];
    const lastSourcePosition = this.pending.length - 1;
    const phaseEpsilon = 1e-9;
    while (this.phase <= lastSourcePosition + phaseEpsilon) {
      const left = Math.min(Math.floor(this.phase), this.pending.length - 1);
      const right = Math.min(left + 1, this.pending.length - 1);
      const fraction = this.phase - left;
      output.push(floatToPcm16(this.pending[left] + (this.pending[right] - this.pending[left]) * fraction));
      this.phase += this.ratio;
    }
    this.pending = new Float32Array(0);
    return Int16Array.from(output);
  }
}

/**
 * Resample one complete mono Float32 buffer to signed PCM.
 * Linear interpolation is continuous within the buffer and flushes its tail.
 */
export function resampleToPcm16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): Int16Array {
  const resampler = new Pcm16Resampler(inputSampleRate, targetSampleRate);
  const output = resampler.process(input);
  const tail = resampler.flush();
  const result = new Int16Array(output.length + tail.length);
  result.set(output);
  result.set(tail, output.length);
  return result;
}

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

/** Build a RIFF/WAVE PCM header and payload without retaining raw samples. */
export function encodePcm16Wav(
  pcm: Int16Array,
  sampleRate = TARGET_SAMPLE_RATE,
  channelCount = CHANNEL_COUNT,
): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new RangeError('sampleRate must be a positive integer');
  }
  if (!Number.isInteger(channelCount) || channelCount <= 0) {
    throw new RangeError('channelCount must be a positive integer');
  }
  const bytesPerSample = 2;
  const dataSize = pcm.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * bytesPerSample, true);
  view.setUint16(32, channelCount * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);
  new Uint8Array(buffer, 44).set(
    new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
  );
  return new Uint8Array(buffer);
}

export function durationMsFromSampleCount(
  sampleCount: number,
  sampleRate = TARGET_SAMPLE_RATE,
): number {
  if (!Number.isFinite(sampleCount) || sampleCount < 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return 0;
  }
  return (sampleCount / sampleRate) * 1000;
}

export function isRecordingLongEnough(
  durationMs: number,
  minimumMs = MIN_RECORDING_MS,
): boolean {
  return Number.isFinite(durationMs) && durationMs >= minimumMs;
}

/** Encode a WAV byte sequence as base64 without leaking audio through logs. */
export function encodeBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
  }
  // Node's test runtime may not expose btoa; this small fallback avoids
  // shipping a Node-only Buffer reference in the browser bundle.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const combined = (first << 16) | (second << 8) | third;
    result += alphabet[(combined >> 18) & 63];
    result += alphabet[(combined >> 12) & 63];
    result += index + 1 < bytes.length ? alphabet[(combined >> 6) & 63] : '=';
    result += index + 2 < bytes.length ? alphabet[combined & 63] : '=';
  }
  return result;
}

export function encodePcm16WavBase64(
  pcm: Int16Array,
  sampleRate = TARGET_SAMPLE_RATE,
  channelCount = CHANNEL_COUNT,
): string {
  return encodeBase64(encodePcm16Wav(pcm, sampleRate, channelCount));
}

function pcmBlobFromChunk(pcm: Int16Array): Blob {
  const bytes = new Uint8Array(pcm.byteLength);
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  return new Blob([bytes], { type: 'audio/pcm' });
}

export interface AudioCaptureResult {
  wav: Blob;
  audioBase64: string;
  durationMs: number;
  sampleCount: number;
  rmsDbfs: number;
  peakDbfs: number;
}

export interface AudioCaptureSession {
  stop: () => Promise<AudioCaptureResult>;
  discard: () => Promise<void>;
}

interface AudioCaptureResources {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  node: AudioNode;
  cleanup: () => Promise<void>;
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

async function releaseResources(resources: AudioCaptureResources): Promise<void> {
  try {
    resources.source.disconnect();
  } finally {
    try {
      resources.node.disconnect();
    } finally {
      stopTracks(resources.stream);
      if (resources.context.state !== 'closed') {
        await resources.context.close().catch(() => undefined);
      }
    }
  }
}

function audioConstraints(): MediaStreamConstraints {
  return {
    audio: {
      channelCount: CHANNEL_COUNT,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  };
}

/** Create one capture session. The caller must stop or discard it exactly once. */
export async function startAudioCapture(): Promise<AudioCaptureSession> {
  if (!navigator.mediaDevices?.getUserMedia) {
    // 能力缺失（非安全上下文）：与权限被拒分开报，别让用户去授权一个不存在的权限。
    throw new DOMException('getUserMedia is unavailable', 'NotSupportedError');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(audioConstraints());
  } catch (error) {
    throw error;
  }

  let context: AudioContext | null = null;
  const parts: Blob[] = [];
  let sampleCount = 0;
  let resources: AudioCaptureResources | null = null;
  let settled = false;
  let flushResampler: (() => Int16Array) | null = null;
  const appendPcm = (pcm: Int16Array): void => {
    if (pcm.length > 0) {
      sampleCount += pcm.length;
      // Each callback becomes an independent Blob, as required by the
      // capture contract. Raw samples are never accumulated in a JS array.
      parts.push(pcmBlobFromChunk(pcm));
    }
  };

  try {
    const AudioContextConstructor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) {
      throw new Error('AudioContext is unavailable');
    }
    context = new AudioContextConstructor();
    const source = context.createMediaStreamSource(stream);
    const sampleRate = context.sampleRate;
    const resampler = new Pcm16Resampler(sampleRate);
    flushResampler = () => resampler.flush();
    const appendChunk = (chunk: Float32Array): void => {
      appendPcm(resampler.process(chunk));
    };

    const attachScriptProcessor = (processor: ScriptProcessorNode): ScriptProcessorNode => {
      processor.onaudioprocess = (event: AudioProcessingEvent) => {
        if (!settled) {
          appendChunk(event.inputBuffer.getChannelData(0));
        }
      };
      return processor;
    };
    let node: AudioNode;
    if (context.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        await context.audioWorklet.addModule(new URL('./audio-capture.worklet.ts', import.meta.url));
        const worklet = new AudioWorkletNode(context, 'voice-input-processor', {
          channelCount: CHANNEL_COUNT,
          channelCountMode: 'explicit',
          channelInterpretation: 'speakers',
        });
        worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (!settled && event.data instanceof Float32Array) {
            appendChunk(event.data);
          }
        };
        node = worklet;
      } catch {
        node = attachScriptProcessor(context.createScriptProcessor(4096, CHANNEL_COUNT, CHANNEL_COUNT));
      }
    } else {
      node = attachScriptProcessor(context.createScriptProcessor(4096, CHANNEL_COUNT, CHANNEL_COUNT));
    }

    source.connect(node);
    node.connect(context.destination);
    if (context.state === 'suspended') {
      await context.resume();
    }
    resources = {
      stream,
      context,
      source,
      node,
      cleanup: async () => {
        await releaseResources({ stream, context: context!, source, node, cleanup: async () => {} });
      },
    };
  } catch (error) {
    stopTracks(stream);
    if (context && context.state !== 'closed') {
      await context.close().catch(() => undefined);
    }
    throw error;
  }

  const finish = async (discard: boolean): Promise<AudioCaptureResult | undefined> => {
    if (settled) {
      return undefined;
    }
    settled = true;
    if (!resources) {
      return undefined;
    }
    await resources.cleanup();
    if (discard) {
      parts.length = 0;
      return undefined;
    }
    if (flushResampler) {
      appendPcm(flushResampler());
    }
    const pcmBlob = new Blob(parts, { type: 'audio/pcm' });
    const pcmBytes = new Uint8Array(await pcmBlob.arrayBuffer());
    const pcm = new Int16Array(pcmBytes.buffer, pcmBytes.byteOffset, Math.floor(pcmBytes.byteLength / 2));
    const { rmsDbfs, peakDbfs } = measurePcmLoudness(pcm);
    const wavBytes = encodePcm16Wav(pcm);
    const wavBuffer = new ArrayBuffer(wavBytes.byteLength);
    new Uint8Array(wavBuffer).set(wavBytes);
    const wav = new Blob([wavBuffer], { type: 'audio/wav' });
    return {
      wav,
      audioBase64: encodeBase64(wavBytes),
      durationMs: durationMsFromSampleCount(sampleCount),
      sampleCount,
      rmsDbfs,
      peakDbfs,
    };
  };

  return {
    stop: async () => {
      const result = await finish(false);
      if (!result) {
        throw new Error('Audio capture session was already closed');
      }
      return result;
    },
    discard: async () => {
      await finish(true);
    },
  };
}

export const createAudioCapture = startAudioCapture;
