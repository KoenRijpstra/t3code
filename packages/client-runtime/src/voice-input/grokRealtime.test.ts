import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildGrokRealtimeSessionUpdate,
  createGrokRealtimeConnection,
  float32ToPcm16Bytes,
  normalizeGrokKeyterms,
  pcm16BytesToFloat32,
  resolveGrokLanguageHint,
  type GrokRealtimeSocket,
  type GrokRealtimeTranscriptEntry,
} from "./grokRealtime.ts";

class FakeRealtimeSocket implements GrokRealtimeSocket {
  binaryType = "";
  readyState = 0;
  readonly sent: Array<string | ArrayBuffer | ArrayBufferView> = [];
  closedWith: { code?: number | undefined; reason?: string | undefined } | null = null;
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
    this.emit("close", { code: code ?? 1000, reason: reason ?? "" });
  }

  addEventListener(type: string, listener: (event: any) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", undefined);
  }

  emitJson(payload: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(payload) });
  }

  emitBinary(bytes: ArrayBuffer): void {
    this.emit("message", { data: bytes });
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

describe("grokRealtime helpers", () => {
  it("maps speech languages to xAI-accepted BCP-47 language hints", () => {
    expect(resolveGrokLanguageHint("auto")).toBeUndefined();
    expect(resolveGrokLanguageHint("en")).toBe("en");
    expect(resolveGrokLanguageHint("es")).toBe("es-ES");
    expect(resolveGrokLanguageHint("es-MX")).toBe("es-MX");
    expect(resolveGrokLanguageHint("pt")).toBe("pt-BR");
    expect(resolveGrokLanguageHint("pt-PT")).toBe("pt-PT");
    expect(resolveGrokLanguageHint("ja")).toBe("ja");
    expect(resolveGrokLanguageHint("unknown-lang")).toBeUndefined();
  });

  it("normalizes keyterms within xAI 100-term and 50-char limits", () => {
    const terms = [
      "T3 Code",
      "t3 code",
      "x".repeat(51),
      ...Array.from({ length: 120 }, (_, index) => `term-${index}`),
    ];
    const normalized = normalizeGrokKeyterms(terms);
    expect(normalized).toHaveLength(100);
    expect(normalized[0]).toBe("T3 Code");
    expect(normalized.every((term) => term.length <= 50)).toBe(true);
  });

  it("builds a complete session.update payload with binary audio transport and tools", () => {
    const update = buildGrokRealtimeSessionUpdate({
      voice: "ara",
      instructions: "Be concise.",
      speed: 1.25,
      turnDetection: "server_vad",
      reasoningEffort: "high",
      webSearch: true,
      xSearch: false,
      language: "es",
      keyterms: ["T3 Code", "Effect"],
      tools: [
        {
          name: "send_to_agent",
          description: "Send a prompt to the thread agent.",
          parameters: { type: "object", properties: { prompt: { type: "string" } } },
          execute: () => ({ ok: true }),
        },
      ],
    });
    expect(update).toMatchObject({
      type: "session.update",
      session: {
        voice: "ara",
        instructions: "Be concise.",
        reasoning: { effort: "high" },
        turn_detection: { type: "server_vad" },
        resumption: { enabled: true },
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24_000 },
            transport: "binary",
            transcription: {
              model: "grok-transcribe",
              language_hint: "es-ES",
              keyterms: ["T3 Code", "Effect"],
            },
          },
          output: {
            format: { type: "audio/pcm", rate: 24_000 },
            transport: "binary",
            speed: 1.25,
          },
        },
        tools: [
          { type: "web_search" },
          {
            type: "function",
            name: "send_to_agent",
            description: "Send a prompt to the thread agent.",
          },
        ],
      },
    });
  });

  it("round-trips Float32 samples through little-endian PCM16 bytes", () => {
    const input = new Float32Array([-1, -0.5, 0, 0.5, 1]);
    const decoded = pcm16BytesToFloat32(float32ToPcm16Bytes(input));
    expect(decoded.length).toBe(input.length);
    expect(decoded[0]).toBeCloseTo(-1, 3);
    expect(decoded[2]).toBeCloseTo(0, 4);
    expect(decoded[3]).toBeCloseTo(0.5, 3);
    expect(decoded[4]).toBeCloseTo(1, 3);
  });
});

describe("createGrokRealtimeConnection", () => {
  it("authenticates with xai-client-secret subprotocol, flushes early audio, and handles barge-in and transcripts", () => {
    const socket = new FakeRealtimeSocket();
    const createSocket = vi.fn(() => socket);
    const phases: string[] = [];
    const audioChunks: Float32Array[] = [];
    const interrupts = vi.fn();
    const conversationIds: string[] = [];
    let latestTranscript: ReadonlyArray<GrokRealtimeTranscriptEntry> = [];

    const connection = createGrokRealtimeConnection({
      url: "wss://api.x.ai/v1/realtime?model=grok-voice-latest",
      token: "ephemeral-secret",
      conversationId: "conv-1",
      config: {
        voice: "eve",
        instructions: "Help the user.",
        speed: 1,
        turnDetection: "server_vad",
        reasoningEffort: "high",
        webSearch: false,
        xSearch: false,
      },
      createSocket,
      onPhaseChange: (phase) => phases.push(phase),
      onAudio: (samples) => audioChunks.push(samples),
      onInterrupt: interrupts,
      onTranscript: (entries) => {
        latestTranscript = entries;
      },
      onConversationId: (id) => conversationIds.push(id),
      onError: () => {},
      onClose: () => {},
    });

    expect(createSocket).toHaveBeenCalledWith(
      "wss://api.x.ai/v1/realtime?model=grok-voice-latest&conversation_id=conv-1",
      ["xai-client-secret.ephemeral-secret"],
    );

    const earlyPcm = float32ToPcm16Bytes(new Float32Array([0.25, -0.25]));
    connection.sendPcm16(earlyPcm);
    expect(socket.sent).toHaveLength(0);

    socket.open();
    expect(socket.sent).toHaveLength(2);
    expect(JSON.parse(String(socket.sent[0]))).toMatchObject({ type: "session.update" });
    expect(socket.sent[1]).toBe(earlyPcm);

    socket.emitJson({ type: "conversation.created", conversation: { id: "conv-2" } });
    expect(conversationIds).toEqual(["conv-2"]);

    socket.emitJson({
      type: "conversation.item.input_audio_transcription.updated",
      item_id: "item-u1",
      transcript: "Hello",
    });
    socket.emitJson({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item-u1",
      transcript: "Hello Grok",
    });
    expect(latestTranscript).toHaveLength(1);
    expect(latestTranscript[0]).toMatchObject({ role: "user", text: "Hello Grok", final: true });

    socket.emitJson({ type: "response.created" });
    const responsePcm = float32ToPcm16Bytes(new Float32Array([0.5, -0.5]));
    socket.emitBinary(responsePcm.buffer);
    socket.emitJson({ type: "response.output_audio_transcript.delta", delta: "Hi " });
    socket.emitJson({ type: "response.output_audio_transcript.delta", delta: "there!" });
    socket.emitJson({ type: "response.output_audio_transcript.done", transcript: "Hi there!" });

    expect(audioChunks).toHaveLength(1);
    expect(latestTranscript[1]).toMatchObject({
      role: "assistant",
      text: "Hi there!",
      final: true,
    });

    socket.emitJson({ type: "input_audio_buffer.speech_started" });
    expect(interrupts).toHaveBeenCalledTimes(1);
    expect(phases.at(-1)).toBe("listening");

    connection.close();
    expect(socket.closedWith).toEqual({ code: 1000, reason: "Session ended" });
  });

  it("executes parallel function calls and emits a single response.create after all outputs", async () => {
    const socket = new FakeRealtimeSocket();
    const first = Promise.withResolvers<{ ok: boolean; summary: string }>();
    const second = Promise.withResolvers<{ status: string; summary: string }>();

    const connection = createGrokRealtimeConnection({
      url: "wss://api.x.ai/v1/realtime?model=grok-voice-latest",
      token: "ephemeral-secret",
      config: {
        voice: "eve",
        instructions: "Help the user.",
        speed: 1,
        turnDetection: "server_vad",
        reasoningEffort: "high",
        webSearch: false,
        xSearch: false,
        tools: [
          {
            name: "first_tool",
            description: "First tool",
            parameters: { type: "object", properties: {} },
            execute: () => first.promise,
          },
          {
            name: "second_tool",
            description: "Second tool",
            parameters: { type: "object", properties: {} },
            execute: () => second.promise,
          },
        ],
      },
      createSocket: () => socket,
      onPhaseChange: () => {},
      onAudio: () => {},
      onInterrupt: () => {},
      onTranscript: () => {},
      onError: () => {},
      onClose: () => {},
    });

    socket.open();
    socket.sent.length = 0;

    socket.emitJson({ type: "response.created" });
    socket.emitJson({
      type: "response.function_call_arguments.done",
      name: "first_tool",
      call_id: "call-1",
      arguments: "{}",
    });
    socket.emitJson({
      type: "response.function_call_arguments.done",
      name: "second_tool",
      call_id: "call-2",
      arguments: "{}",
    });
    first.resolve({ ok: true, summary: "First done" });
    await Promise.resolve();
    // Still waiting for response.done and second_tool before emitting outputs / response.create.
    expect(socket.sent).toHaveLength(0);

    socket.emitJson({ type: "response.done" });
    await Promise.resolve();
    expect(socket.sent).toHaveLength(0);

    second.resolve({ status: "idle", summary: "Second done" });
    await vi.waitFor(() => {
      expect(socket.sent).toHaveLength(3);
    });
    const messages = socket.sent.map((item) => JSON.parse(String(item)));
    expect(messages[0]).toMatchObject({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "call-1" },
    });
    expect(messages[1]).toMatchObject({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "call-2" },
    });
    expect(messages[2]).toEqual({ type: "response.create" });
    connection.close();
  });
});
