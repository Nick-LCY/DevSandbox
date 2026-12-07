declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

/**
 * AudioWorklet processor for voice input. It emits Float32 chunks and writes
 * silence to its output, so connecting it to AudioContext.destination cannot
 * feed the microphone back to the speakers.
 */
class VoiceInputProcessor extends AudioWorkletProcessor {
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    _parameters: Record<string, Float32Array>,
  ): boolean {
    const input = inputs[0]?.[0];
    if (input && input.length > 0) {
      this.port.postMessage(input.slice());
    }
    for (const output of outputs[0] ?? []) {
      output.fill(0);
    }
    return true;
  }
}

registerProcessor('voice-input-processor', VoiceInputProcessor);
