import type {
  RealtimeSpeechReasoningEffort,
  RealtimeSpeechTurnDetection,
} from "@t3tools/contracts";
import { mFallback, msg, type M } from "gt-i18n";

export const GROK_REALTIME_SAMPLE_RATE = 24_000;
const MAX_KEYTERMS = 100;
const MAX_KEYTERM_LENGTH = 50;
// Buffer up to ~2 seconds of 24 kHz mono Int16 PCM while the WebSocket handshake completes.
const MAX_EARLY_AUDIO_BYTES = GROK_REALTIME_SAMPLE_RATE * 2 * 2;

const GROK_LANGUAGE_HINTS = new Set([
  "en",
  "ar-EG",
  "ar-SA",
  "ar-AE",
  "bn",
  "zh",
  "fr",
  "de",
  "hi",
  "id",
  "it",
  "ja",
  "ko",
  "pt-BR",
  "pt-PT",
  "ru",
  "es-MX",
  "es-ES",
  "tr",
  "vi",
]);

const GROK_LANGUAGE_FALLBACKS: Record<string, string> = {
  ar: "ar-SA",
  es: "es-ES",
  pt: "pt-BR",
};

/**
 * Maps a T3 Code speech language code to a BCP-47 hint accepted by xAI Realtime.
 * Bare `es` and `pt` are rejected by xAI, so they map to regional variants.
 */
export function resolveGrokLanguageHint(language: string): string | undefined {
  const trimmed = language.trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") return undefined;
  if (GROK_LANGUAGE_HINTS.has(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  for (const candidate of GROK_LANGUAGE_HINTS) {
    if (candidate.toLowerCase() === lower) return candidate;
  }
  const base = lower.split(/[-_]/)[0] ?? "";
  if (base in GROK_LANGUAGE_FALLBACKS) return GROK_LANGUAGE_FALLBACKS[base];
  if (GROK_LANGUAGE_HINTS.has(base)) return base;
  return undefined;
}

/** Deduplicates and bounds vocabulary keyterms to xAI's 100-term / 50-char limits. */
export function normalizeGrokKeyterms(terms: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of terms) {
    const term = raw.trim();
    if (!term || term.length > MAX_KEYTERM_LENGTH) continue;
    const key = term.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term);
    if (result.length >= MAX_KEYTERMS) break;
  }
  return result;
}

export function float32ToPcm16Bytes(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let index = 0; index < samples.length; index++) {
    const clamped = Math.max(-1, Math.min(1, samples[index]!));
    view.setInt16(index * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true);
  }
  return new Uint8Array(buffer);
}

export function pcm16BytesToFloat32(bytes: ArrayBuffer | Uint8Array): Float32Array {
  const view =
    bytes instanceof Uint8Array
      ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new DataView(bytes);
  const length = Math.floor(view.byteLength / 2);
  const samples = new Float32Array(length);
  for (let index = 0; index < length; index++) {
    samples[index] = view.getInt16(index * 2, true) / 32768;
  }
  return samples;
}

export function base64ToPcm16Float32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return pcm16BytesToFloat32(bytes);
}

export type GrokRealtimePhase =
  | "idle"
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "error";

export type GrokRealtimeTranscriptEntry = {
  readonly id: string;
  readonly role: "user" | "assistant" | "tool";
  readonly text: string;
  readonly final: boolean;
  readonly toolName?: string | undefined;
};

export type GrokRealtimeToolDefinition = {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
};

export type GrokRealtimeSessionConfig = {
  readonly voice: string;
  readonly instructions: string;
  readonly speed: number;
  readonly turnDetection: RealtimeSpeechTurnDetection;
  readonly reasoningEffort: RealtimeSpeechReasoningEffort;
  readonly webSearch: boolean;
  readonly xSearch: boolean;
  readonly language?: string | undefined;
  readonly keyterms?: ReadonlyArray<string> | undefined;
  readonly tools?: ReadonlyArray<GrokRealtimeToolDefinition> | undefined;
  readonly sampleRate?: number | undefined;
};

export function buildGrokRealtimeSessionUpdate(config: GrokRealtimeSessionConfig) {
  const sampleRate = config.sampleRate ?? GROK_REALTIME_SAMPLE_RATE;
  const languageHint = config.language ? resolveGrokLanguageHint(config.language) : undefined;
  const keyterms = config.keyterms ? normalizeGrokKeyterms(config.keyterms) : [];
  const tools: Array<Record<string, unknown>> = [];
  if (config.webSearch) tools.push({ type: "web_search" });
  if (config.xSearch) tools.push({ type: "x_search" });
  for (const tool of config.tools ?? []) {
    tools.push({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    });
  }
  return {
    type: "session.update",
    session: {
      voice: config.voice || "eve",
      instructions: config.instructions,
      reasoning: { effort: config.reasoningEffort },
      turn_detection: config.turnDetection === "server_vad" ? { type: "server_vad" } : null,
      resumption: { enabled: true },
      audio: {
        input: {
          format: { type: "audio/pcm", rate: sampleRate },
          transport: "binary",
          transcription: {
            model: "grok-transcribe",
            ...(languageHint ? { language_hint: languageHint } : {}),
            ...(keyterms.length > 0 ? { keyterms } : {}),
          },
        },
        output: {
          format: { type: "audio/pcm", rate: sampleRate },
          transport: "binary",
          speed: config.speed,
        },
      },
      ...(tools.length > 0 ? { tools } : {}),
    },
  };
}

export interface GrokRealtimeSocket {
  binaryType: string;
  readonly readyState: number;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: unknown) => void,
  ): void;
}

export interface GrokRealtimeConnectionOptions {
  readonly url: string;
  readonly token: string;
  readonly conversationId?: string | undefined;
  readonly config: GrokRealtimeSessionConfig;
  readonly resolve?: M | undefined;
  readonly createSocket?: (url: string, protocols: string[]) => GrokRealtimeSocket;
  readonly onPhaseChange: (phase: GrokRealtimePhase) => void;
  readonly onAudio: (samples: Float32Array) => void;
  readonly onInterrupt: () => void;
  readonly onTranscript: (entries: ReadonlyArray<GrokRealtimeTranscriptEntry>) => void;
  readonly onConversationId?: (conversationId: string) => void;
  readonly onActiveToolChange?: (toolName: string | null) => void;
  readonly onError: (message: string) => void;
  readonly onClose: (unexpected: boolean, reason?: string) => void;
}

export interface GrokRealtimeConnection {
  readonly sendPcm16: (bytes: Uint8Array<ArrayBuffer>) => void;
  readonly commitAudio: () => void;
  readonly clearAudio: () => void;
  readonly sendText: (text: string) => void;
  readonly interrupt: () => void;
  readonly updateConfig: (config: GrokRealtimeSessionConfig) => void;
  readonly close: () => void;
}

const WS_OPEN = 1;

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function createGrokRealtimeConnection(
  options: GrokRealtimeConnectionOptions,
): GrokRealtimeConnection {
  let config = options.config;
  let phase: GrokRealtimePhase = "connecting";
  let closed = false;
  let closedByClient = false;
  let opened = false;
  let earlyAudio: Uint8Array<ArrayBuffer>[] = [];
  let earlyAudioBytes = 0;
  let transcript: GrokRealtimeTranscriptEntry[] = [];
  let activeUserEntryId: string | null = null;
  let activeAssistantEntryId: string | null = null;
  let nextEntryNumber = 1;
  let responseInFlight = false;
  let pendingToolCalls: Array<{
    readonly callId: string;
    readonly name: string;
    readonly promise: Promise<string>;
  }> = [];
  let awaitingResponseDoneForTools = false;

  const setPhase = (next: GrokRealtimePhase) => {
    if (closed || phase === next) return;
    phase = next;
    options.onPhaseChange(next);
  };

  const emitTranscript = () => {
    options.onTranscript(transcript);
  };

  const upsertEntry = (
    id: string,
    role: GrokRealtimeTranscriptEntry["role"],
    updater: (existing: GrokRealtimeTranscriptEntry | undefined) => GrokRealtimeTranscriptEntry,
  ) => {
    const index = transcript.findIndex((entry) => entry.id === id);
    if (index === -1) {
      transcript = [...transcript, updater(undefined)];
    } else {
      const next = [...transcript];
      next[index] = updater(next[index]);
      transcript = next;
    }
    if (transcript.length > 100) transcript = transcript.slice(-100);
    emitTranscript();
  };

  const resolve = options.resolve ?? mFallback;
  const url = new URL(options.url);
  if (options.conversationId) url.searchParams.set("conversation_id", options.conversationId);
  const socketFactory =
    options.createSocket ??
    ((targetUrl: string, protocols: string[]) =>
      new WebSocket(targetUrl, protocols) as unknown as GrokRealtimeSocket);
  const socket = socketFactory(url.toString(), [`xai-client-secret.${options.token}`]);
  socket.binaryType = "arraybuffer";

  const sendJson = (payload: Record<string, unknown>) => {
    if (closed || socket.readyState !== WS_OPEN) return;
    socket.send(JSON.stringify(payload));
  };

  const flushToolCallsIfReady = () => {
    if (closed || awaitingResponseDoneForTools || pendingToolCalls.length === 0) return;
    const batch = pendingToolCalls;
    pendingToolCalls = [];
    void Promise.all(batch.map((item) => item.promise.then((output) => ({ item, output })))).then(
      (results) => {
        if (closed) return;
        options.onActiveToolChange?.(null);
        for (const { item, output } of results) {
          sendJson({
            type: "conversation.item.create",
            item: {
              type: "function_call_output",
              call_id: item.callId,
              output,
            },
          });
        }
        sendJson({ type: "response.create" });
        setPhase("thinking");
      },
    );
  };

  const handleToolCall = (event: Record<string, unknown>) => {
    const name = asString(event.name);
    const callId = asString(event.call_id);
    if (!name || !callId) return;
    const rawArgs = asString(event.arguments) ?? "{}";
    const parsedArgs = parseJsonObject(rawArgs) ?? {};
    const tool = config.tools?.find((candidate) => candidate.name === name);
    options.onActiveToolChange?.(name);
    const entryId = `tool-${nextEntryNumber++}`;
    upsertEntry(entryId, "tool", () => ({
      id: entryId,
      role: "tool",
      toolName: name,
      text: resolve(msg`Running ${{ name }}…`),
      final: false,
    }));
    const promise = (async () => {
      if (!tool) {
        upsertEntry(entryId, "tool", (existing) => ({
          ...(existing ?? { id: entryId, role: "tool" }),
          toolName: name,
          text: resolve(msg`Unknown tool: ${{ name }}`),
          final: true,
        }));
        // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing tool error
        return JSON.stringify({ error: `Unknown tool: ${name}` });
      }
      try {
        const result = await tool.execute(parsedArgs);
        const summary =
          typeof result === "object" &&
          result !== null &&
          "summary" in result &&
          typeof result.summary === "string"
            ? result.summary
            : resolve(msg`Completed ${{ name }}`);
        upsertEntry(entryId, "tool", (existing) => ({
          ...(existing ?? { id: entryId, role: "tool" }),
          toolName: name,
          text: summary,
          final: true,
        }));
        return JSON.stringify(result ?? { ok: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        upsertEntry(entryId, "tool", (existing) => ({
          ...(existing ?? { id: entryId, role: "tool" }),
          toolName: name,
          text: resolve(msg`${{ name }} failed: ${{ message }}`),
          final: true,
        }));
        return JSON.stringify({ error: message });
      }
    })();
    pendingToolCalls.push({ callId, name, promise });
    if (!responseInFlight) {
      awaitingResponseDoneForTools = false;
      flushToolCallsIfReady();
    }
  };

  const handleBinaryAudio = (buffer: ArrayBuffer) => {
    if (closed || buffer.byteLength < 2) return;
    setPhase("speaking");
    options.onAudio(pcm16BytesToFloat32(buffer));
  };

  const handleJsonEvent = (event: Record<string, unknown>) => {
    const type = asString(event.type);
    if (!type) return;
    switch (type) {
      case "conversation.created": {
        const conversation = asRecord(event.conversation);
        const id = asString(conversation?.id);
        if (id) options.onConversationId?.(id);
        break;
      }
      case "session.created":
      case "session.updated": {
        if (phase === "connecting") setPhase("listening");
        break;
      }
      case "input_audio_buffer.speech_started": {
        options.onInterrupt();
        activeAssistantEntryId = null;
        setPhase("listening");
        break;
      }
      case "input_audio_buffer.speech_stopped": {
        setPhase("thinking");
        break;
      }
      case "conversation.item.input_audio_transcription.updated": {
        const text = asString(event.transcript)?.trim();
        if (!text) break;
        const itemId =
          asString(event.item_id) ?? (activeUserEntryId ??= `user-${nextEntryNumber++}`);
        activeUserEntryId = itemId;
        upsertEntry(itemId, "user", () => ({
          id: itemId,
          role: "user",
          text,
          final: false,
        }));
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const text = asString(event.transcript)?.trim();
        const itemId = asString(event.item_id) ?? activeUserEntryId ?? `user-${nextEntryNumber++}`;
        activeUserEntryId = null;
        if (!text) break;
        upsertEntry(itemId, "user", () => ({
          id: itemId,
          role: "user",
          text,
          final: true,
        }));
        break;
      }
      case "response.created": {
        responseInFlight = true;
        awaitingResponseDoneForTools = true;
        activeAssistantEntryId = `assistant-${nextEntryNumber++}`;
        setPhase("thinking");
        break;
      }
      case "response.output_audio.delta":
      case "response.audio.delta": {
        const delta = asString(event.delta);
        if (!delta) break;
        setPhase("speaking");
        options.onAudio(base64ToPcm16Float32(delta));
        break;
      }
      case "response.output_audio_transcript.delta":
      case "response.output_text.delta":
      case "response.text.delta": {
        const delta = asString(event.delta);
        if (!delta) break;
        const id = (activeAssistantEntryId ??= `assistant-${nextEntryNumber++}`);
        upsertEntry(id, "assistant", (existing) => ({
          id,
          role: "assistant",
          text: `${existing?.text ?? ""}${delta}`,
          final: false,
        }));
        break;
      }
      case "response.output_audio_transcript.done": {
        const finalText = asString(event.transcript)?.trim();
        const id = activeAssistantEntryId;
        if (!id) break;
        upsertEntry(id, "assistant", (existing) => ({
          id,
          role: "assistant",
          text: finalText || existing?.text || "",
          final: true,
        }));
        break;
      }
      case "response.function_call_arguments.done": {
        handleToolCall(event);
        break;
      }
      case "response.done": {
        responseInFlight = false;
        awaitingResponseDoneForTools = false;
        if (activeAssistantEntryId) {
          const id = activeAssistantEntryId;
          const existing = transcript.find((entry) => entry.id === id);
          if (existing && !existing.final) {
            upsertEntry(id, "assistant", () => ({ ...existing, final: true }));
          }
          activeAssistantEntryId = null;
        }
        if (pendingToolCalls.length > 0) {
          flushToolCallsIfReady();
        } else {
          setPhase("listening");
        }
        break;
      }
      case "error": {
        const errorObj = asRecord(event.error);
        const message =
          asString(errorObj?.message) ?? asString(event.message) ?? "Grok voice returned an error.";
        options.onError(message);
        break;
      }
    }
  };

  socket.addEventListener("open", () => {
    if (closed) return;
    opened = true;
    sendJson(buildGrokRealtimeSessionUpdate(config));
    for (const chunk of earlyAudio) {
      socket.send(chunk);
    }
    earlyAudio = [];
    earlyAudioBytes = 0;
    setPhase("listening");
  });

  socket.addEventListener("message", (event) => {
    if (closed) return;
    const data = asRecord(event)?.data;
    if (data instanceof ArrayBuffer) {
      handleBinaryAudio(data);
      return;
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      void data.arrayBuffer().then(handleBinaryAudio);
      return;
    }
    if (typeof data === "string") {
      const parsed = parseJsonObject(data);
      if (parsed) handleJsonEvent(parsed);
    }
  });

  socket.addEventListener("error", () => {
    if (closed || closedByClient) return;
    options.onError(resolve(msg("Connection to Grok Voice failed.")));
  });

  socket.addEventListener("close", (event) => {
    if (closed) return;
    closed = true;
    earlyAudio = [];
    earlyAudioBytes = 0;
    options.onActiveToolChange?.(null);
    const closeRecord = asRecord(event);
    const code = typeof closeRecord?.code === "number" ? closeRecord.code : undefined;
    const reason = asString(closeRecord?.reason);
    const unexpected = !closedByClient && code !== 1000;
    if (unexpected) setPhase("error");
    options.onClose(unexpected, reason || undefined);
  });

  return {
    sendPcm16(bytes) {
      if (closed || bytes.byteLength === 0) return;
      if (!opened) {
        if (earlyAudioBytes + bytes.byteLength <= MAX_EARLY_AUDIO_BYTES) {
          earlyAudio.push(bytes);
          earlyAudioBytes += bytes.byteLength;
        }
        return;
      }
      if (socket.readyState === WS_OPEN) socket.send(bytes);
    },
    commitAudio() {
      sendJson({ type: "input_audio_buffer.commit" });
      sendJson({ type: "response.create" });
      setPhase("thinking");
    },
    clearAudio() {
      sendJson({ type: "input_audio_buffer.clear" });
    },
    sendText(text) {
      const trimmed = text.trim();
      if (!trimmed) return;
      const entryId = `user-${nextEntryNumber++}`;
      upsertEntry(entryId, "user", () => ({
        id: entryId,
        role: "user",
        text: trimmed,
        final: true,
      }));
      sendJson({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: trimmed }],
        },
      });
      sendJson({ type: "response.create" });
      setPhase("thinking");
    },
    interrupt() {
      options.onInterrupt();
      sendJson({ type: "response.cancel" });
      if (phase === "speaking" || phase === "thinking") setPhase("listening");
    },
    updateConfig(nextConfig) {
      config = nextConfig;
      if (opened && !closed) sendJson(buildGrokRealtimeSessionUpdate(config));
    },
    close() {
      if (closed) return;
      closedByClient = true;
      closed = true;
      earlyAudio = [];
      earlyAudioBytes = 0;
      options.onActiveToolChange?.(null);
      try {
        socket.close(1000, "Session ended");
      } catch {
        // Closing an already closing socket is a no-op.
      }
    },
  };
}
