import { GROK_REALTIME_SAMPLE_RATE } from "@t3tools/client-runtime/voice-input";

/**
 * Gapless streaming PCM player for 24 kHz Grok Realtime audio output.
 * Supports instantaneous barge-in interruption and active-only output loudness metering.
 */
export class RealtimeAudioPlayer {
  private readonly context: AudioContext;
  private readonly analyser: AnalyserNode;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly sampleBuffer: Float32Array<ArrayBuffer>;
  private readonly onLevel: (level: number) => void;
  private nextStartTime = 0;
  private meterTimer: number | null = null;
  private closed = false;

  constructor(onLevel: (level: number) => void) {
    this.onLevel = onLevel;
    this.context = new AudioContext();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.connect(this.context.destination);
    this.sampleBuffer = new Float32Array(this.analyser.fftSize);
  }

  enqueue(samples: Float32Array): void {
    if (this.closed || samples.length === 0) return;
    if (this.context.state === "suspended") {
      void this.context.resume().catch(() => {});
    }
    const audioBuffer = this.context.createBuffer(1, samples.length, GROK_REALTIME_SAMPLE_RATE);
    audioBuffer.copyToChannel(Float32Array.from(samples), 0);
    const source = this.context.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.analyser);
    const now = this.context.currentTime;
    const startAt = Math.max(now + 0.015, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      if (this.sources.size === 0) {
        this.stopMeter();
        this.onLevel(0);
      }
    };
    source.start(startAt);
    this.startMeter();
  }

  flush(): void {
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Source may already have ended.
      }
      source.disconnect();
    }
    this.sources.clear();
    this.nextStartTime = 0;
    this.stopMeter();
    this.onLevel(0);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.flush();
    this.analyser.disconnect();
    void this.context.close().catch(() => {});
  }

  private startMeter(): void {
    if (this.meterTimer !== null || this.closed) return;
    this.meterTimer = window.setInterval(() => {
      if (this.closed || this.sources.size === 0) {
        this.stopMeter();
        this.onLevel(0);
        return;
      }
      this.analyser.getFloatTimeDomainData(this.sampleBuffer);
      let energy = 0;
      for (const sample of this.sampleBuffer) energy += sample * sample;
      const rms = Math.sqrt(energy / this.sampleBuffer.length);
      this.onLevel(Math.min(1, rms * 4));
    }, 50);
  }

  private stopMeter(): void {
    if (this.meterTimer === null) return;
    window.clearInterval(this.meterTimer);
    this.meterTimer = null;
  }
}
