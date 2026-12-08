const TARGET_RATE = 24_000;
// 40 ms frames at 24 kHz keep latency low without flooding the WebSocket.
const FRAME_SAMPLES = 960;

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

/** Linear/FIR resampler targeting 24 kHz mono for Grok Realtime speech-to-speech. */
class RealtimeResampler {
  private readonly ratio: number;
  private readonly coefficients: Float64Array;
  private readonly history: Float32Array;
  private position = 0;
  private phase = 0;

  constructor(inputRate: number) {
    this.ratio = inputRate / TARGET_RATE;
    const isDownsampling = inputRate > TARGET_RATE;
    const taps = isDownsampling ? 47 : 1;
    this.coefficients = new Float64Array(taps);
    this.history = new Float32Array(taps);
    if (!isDownsampling) {
      this.coefficients[0] = 1;
      return;
    }
    const middle = (taps - 1) / 2;
    const cutoff = 10_800 / inputRate;
    let sum = 0;
    for (let index = 0; index < taps; index++) {
      const x = index - middle;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const window = middle === 0 ? 1 : 0.54 - 0.46 * Math.cos((Math.PI * index) / middle);
      this.coefficients[index] = sinc * window;
      sum += this.coefficients[index]!;
    }
    for (let index = 0; index < taps; index++) this.coefficients[index]! /= sum;
  }

  push(samples: Float32Array, emit: (sample: number) => void): void {
    if (this.ratio === 1) {
      for (const sample of samples) emit(Math.max(-1, Math.min(1, sample)));
      return;
    }
    if (this.ratio < 1) {
      // Upsample via linear interpolation when hardware runs below 24 kHz (e.g. 16 kHz Bluetooth HFP).
      for (const sample of samples) {
        const previous = this.history[0]!;
        while (this.phase < 1) {
          const interpolated = previous + (sample - previous) * this.phase;
          emit(Math.max(-1, Math.min(1, interpolated)));
          this.phase += this.ratio;
        }
        this.phase -= 1;
        this.history[0] = sample;
      }
      return;
    }
    for (const sample of samples) {
      this.history[this.position] = sample;
      this.phase += 1;
      if (this.phase >= this.ratio) {
        this.phase -= this.ratio;
        let value = 0;
        for (let tap = 0; tap < this.coefficients.length; tap++) {
          const index = (this.position - tap + this.history.length) % this.history.length;
          value += this.history[index]! * this.coefficients[tap]!;
        }
        emit(Math.max(-1, Math.min(1, value)));
      }
      this.position = (this.position + 1) % this.history.length;
    }
  }
}

class RealtimePcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler = new RealtimeResampler(sampleRate);
  private frame = new Int16Array(FRAME_SAMPLES);
  private frameLength = 0;
  private active = true;
  private levelSamples = 0;
  private levelEnergy = 0;
  private level = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      if (data === "mute") {
        this.active = false;
        this.frameLength = 0;
        this.level = 0;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        this.port.postMessage(0);
      } else if (data === "unmute") {
        this.active = true;
      }
    };
  }

  private flushFrame() {
    const payload = this.frame.buffer.slice(0, this.frameLength * 2);
    this.port.postMessage(payload, [payload]);
    this.frameLength = 0;
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.active) return true;
    const channels = inputs[0];
    if (!channels?.[0]) return true;
    const mono = new Float32Array(channels[0].length);
    for (const channel of channels) {
      for (let index = 0; index < mono.length; index++) {
        mono[index]! += channel[index]! / channels.length;
      }
    }
    for (const sample of mono) {
      this.levelEnergy += sample * sample;
      this.levelSamples++;
      if (this.levelSamples >= sampleRate / 20) {
        const target = Math.min(1, Math.sqrt(this.levelEnergy / this.levelSamples) * 4);
        const timeConstant = target > this.level ? 0.075 : 0.2;
        const decay = Math.exp(-this.levelSamples / sampleRate / timeConstant);
        this.level = target + (this.level - target) * decay;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        this.port.postMessage(this.level);
        this.levelEnergy = 0;
        this.levelSamples = 0;
      }
    }
    this.resampler.push(mono, (sample) => {
      this.frame[this.frameLength++] = Math.round(sample * (sample < 0 ? 32768 : 32767));
      if (this.frameLength === FRAME_SAMPLES) this.flushFrame();
    });
    return true;
  }
}

registerProcessor("t3-realtime-pcm-capture", RealtimePcmCaptureProcessor);
