import {
  createGrokRealtimeConnection,
  createRealtimeSpeechSession,
  type GrokRealtimeConnection,
  type GrokRealtimePhase,
  type GrokRealtimeToolDefinition,
  type GrokRealtimeTranscriptEntry,
} from "@t3tools/client-runtime/voice-input";
import {
  DEFAULT_GROK_REALTIME_MODEL,
  DEFAULT_GROK_REALTIME_VOICE,
  RealtimeSpeechError,
  type RealtimeSpeechSettings,
  type SpeechCustomWords,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { getClientSettings } from "../hooks/useSettings";
import { readPreparedConnection } from "../state/session";
import { chooseRecordingMicrophone } from "./browserMicrophones";
import { readAloudController } from "./readAloud";
import { RealtimeAudioPlayer } from "./realtimeAudioPlayer";
import realtimeWorkletUrl from "./realtimePcmWorklet.ts?worker&url";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

const isRealtimeSpeechError = Schema.is(RealtimeSpeechError);

export interface RealtimeSpeechThreadBridge {
  readonly key: string;
  readonly getContext: () => {
    readonly projectTitle: string | null;
    readonly threadTitle: string | null;
    readonly branch: string | null;
    readonly status: string;
    readonly latestAssistantSummary: string | null;
    readonly projectWords: SpeechCustomWords;
  };
  readonly sendToAgent: (prompt: string) => Promise<void> | void;
  readonly insertIntoDraft: (text: string) => void;
}

export type RealtimeSpeechSnapshot = {
  readonly phase: GrokRealtimePhase;
  readonly muted: boolean;
  readonly talking: boolean;
  readonly startedAt: number | null;
  readonly activeTool: string | null;
  readonly error: string | null;
  readonly transcript: ReadonlyArray<GrokRealtimeTranscriptEntry>;
  readonly turnDetection: RealtimeSpeechSettings["turnDetection"];
  readonly voice: string;
};

const IDLE_SNAPSHOT: RealtimeSpeechSnapshot = {
  phase: "idle",
  muted: false,
  talking: false,
  startedAt: null,
  activeTool: null,
  error: null,
  transcript: [],
  turnDetection: "server_vad",
  voice: DEFAULT_GROK_REALTIME_VOICE,
};

const BASE_VOICE_INSTRUCTIONS = [
  "You are Grok, a concise, natural real-time voice assistant inside T3 Code, a workspace for coding agents.",
  "Keep spoken answers direct and conversational. Avoid reading raw syntax, long code blocks, or markdown formatting aloud unless asked.",
  "When the user wants the coding agent in their active T3 Code thread to inspect code, make edits, run tests, or answer something about their repository, use the send_to_agent tool.",
  "When the user wants to review a prompt before sending, use insert_into_draft. When they ask what the coding agent is doing or said, use get_thread_status.",
].join(" ");

function buildInstructions(
  bridge: RealtimeSpeechThreadBridge | null,
  customInstructions: string,
): string {
  const sections = [BASE_VOICE_INSTRUCTIONS];
  if (bridge) {
    const context = bridge.getContext();
    const details = [
      context.projectTitle ? `Project: ${context.projectTitle}` : null,
      context.threadTitle ? `Thread: ${context.threadTitle}` : null,
      context.branch ? `Branch: ${context.branch}` : null,
      `Agent status: ${context.status}`,
      context.latestAssistantSummary
        ? `Latest agent reply excerpt: ${context.latestAssistantSummary}`
        : null,
    ].filter((line): line is string => line !== null);
    if (details.length > 0) sections.push(`Active T3 Code context:\n${details.join("\n")}`);
  }
  const extra = customInstructions.trim();
  if (extra) sections.push(`User instructions:\n${extra}`);
  return sections.join("\n\n");
}

function buildBridgeTools(
  getBridge: () => RealtimeSpeechThreadBridge | null,
): ReadonlyArray<GrokRealtimeToolDefinition> {
  const sendToAgentDescription =
    "Send a message or coding task directly to the coding agent in the user's active T3 Code thread.";
  const insertIntoDraftDescription =
    "Place drafted prompt text into the T3 Code composer without sending it yet, so the user can review or edit it.";
  const getThreadStatusDescription =
    "Check the current status of the coding agent in the active T3 Code thread and read its latest reply excerpt.";
  return [
    {
      name: "send_to_agent",
      description: sendToAgentDescription,
      parameters: {
        type: "object",
        properties: {
          prompt: {
            type: "string",
            // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing tool parameter description
            description: "The complete instruction or question to send to the coding agent.",
          },
        },
        required: ["prompt"],
      },
      execute: async (args) => {
        const bridge = getBridge();
        if (!bridge) {
          return {
            ok: false,
            // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing tool result
            error: "No active thread is open in T3 Code.",
            summary: m(msg("No active thread open")),
          };
        }
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt) {
          return {
            ok: false,
            // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing tool result
            error: "Prompt cannot be empty.",
            summary: m(msg("Empty prompt")),
          };
        }
        await bridge.sendToAgent(prompt);
        const excerpt = prompt.length > 80 ? `${prompt.slice(0, 80)}…` : prompt;
        return {
          ok: true,
          sent: prompt,
          summary: m(msg`Sent to agent: ${{ excerpt }}`),
        };
      },
    },
    {
      name: "insert_into_draft",
      description: insertIntoDraftDescription,
      parameters: {
        type: "object",
        properties: {
          text: {
            type: "string",
            // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing tool parameter description
            description: "The text to place into the composer draft.",
          },
        },
        required: ["text"],
      },
      execute: (args) => {
        const bridge = getBridge();
        if (!bridge) {
          return {
            ok: false,
            // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing tool result
            error: "No active composer is open in T3 Code.",
            summary: m(msg("No active composer")),
          };
        }
        const text = typeof args.text === "string" ? args.text.trim() : "";
        if (!text) {
          return {
            ok: false,
            // oxlint-disable-next-line t3code/no-untranslated-copy -- model-facing tool result
            error: "Text cannot be empty.",
            summary: m(msg("Empty text")),
          };
        }
        bridge.insertIntoDraft(text);
        return { ok: true, summary: m(msg("Inserted into draft")) };
      },
    },
    {
      name: "get_thread_status",
      description: getThreadStatusDescription,
      parameters: {
        type: "object",
        properties: {},
      },
      execute: () => {
        const bridge = getBridge();
        if (!bridge) {
          return {
            active: false,
            summary: m(msg("No active thread")),
          };
        }
        const context = bridge.getContext();
        return {
          active: true,
          project: context.projectTitle,
          thread: context.threadTitle,
          branch: context.branch,
          status: context.status,
          latestReply: context.latestAssistantSummary,
          summary: m(msg`Thread status: ${{ status: context.status }}`),
        };
      },
    },
  ];
}

async function openRealtimeMicrophone(
  microphoneId: string,
  signal: AbortSignal,
): Promise<MediaStream> {
  const baseAudio: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  };
  const constraints: MediaStreamConstraints = {
    audio: microphoneId ? { ...baseAudio, deviceId: { exact: microphoneId } } : baseAudio,
  };
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (error) {
    const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
    if (!microphoneId || (name !== "OverconstrainedError" && name !== "NotFoundError")) {
      throw error;
    }
    signal.throwIfAborted();
    stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
  }
  if (signal.aborted) {
    stream.getTracks().forEach((track) => track.stop());
    signal.throwIfAborted();
  }
  return stream;
}

class RealtimeSpeechController {
  private snapshot: RealtimeSpeechSnapshot = IDLE_SNAPSHOT;
  private level = 0;
  private readonly listeners = new Set<() => void>();
  private readonly levelListeners = new Set<() => void>();
  private bridge: RealtimeSpeechThreadBridge | null = null;
  private connection: GrokRealtimeConnection | null = null;
  private player: RealtimeAudioPlayer | null = null;
  private captureContext: AudioContext | null = null;
  private captureWorklet: AudioWorkletNode | null = null;
  private mediaStream: MediaStream | null = null;
  private abortController: AbortController | null = null;
  private sessionRunId = 0;
  private lastConversationId: string | undefined;
  private lastConversationAt = 0;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): RealtimeSpeechSnapshot => this.snapshot;

  readonly subscribeLevel = (listener: () => void): (() => void) => {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  };

  readonly getLevel = (): number => this.level;

  registerThreadBridge(bridge: RealtimeSpeechThreadBridge): () => void {
    this.bridge = bridge;
    return () => {
      if (this.bridge === bridge) this.bridge = null;
    };
  }

  async start(overrideSettings?: RealtimeSpeechSettings): Promise<void> {
    const clientSettings = getClientSettings();
    const settings = overrideSettings ?? clientSettings.realtimeSpeech;
    if (settings.provider === "off" || !settings.environmentId) {
      this.publish({
        ...IDLE_SNAPSHOT,
        phase: "error",
        error: m(msg("Configure Grok Voice in Settings → Voice first.")),
      });
      return;
    }
    const prepared = readPreparedConnection(settings.environmentId);
    if (!prepared) {
      this.publish({
        ...IDLE_SNAPSHOT,
        phase: "error",
        error: m(msg("Connect the selected environment before starting Grok Voice.")),
      });
      return;
    }

    this.teardownResources();
    readAloudController.stop();

    const runId = ++this.sessionRunId;
    const abortController = new AbortController();
    this.abortController = abortController;
    const isCurrent = () => runId === this.sessionRunId && !abortController.signal.aborted;
    const manual = settings.turnDetection === "manual";
    const voice = settings.voice || DEFAULT_GROK_REALTIME_VOICE;
    const model = settings.model || DEFAULT_GROK_REALTIME_MODEL;

    this.publish({
      phase: "connecting",
      muted: false,
      talking: !manual,
      startedAt: Date.now(),
      activeTool: null,
      error: null,
      transcript: [],
      turnDetection: settings.turnDetection,
      voice,
    });

    try {
      // Mint the ephemeral token and open the microphone in parallel to minimize startup latency.
      const microphoneIdPromise = chooseRecordingMicrophone();
      const [session, mediaStream] = await Promise.all([
        runEnvironmentSpeech(createRealtimeSpeechSession(prepared, "xai", { model }), {
          signal: abortController.signal,
        }),
        microphoneIdPromise.then((id) => openRealtimeMicrophone(id, abortController.signal)),
      ]);
      if (!isCurrent()) {
        mediaStream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.mediaStream = mediaStream;
      const captureContext = new AudioContext();
      this.captureContext = captureContext;
      await captureContext.audioWorklet.addModule(realtimeWorkletUrl);
      if (!isCurrent()) {
        this.teardownResources();
        return;
      }

      const worklet = new AudioWorkletNode(captureContext, "t3-realtime-pcm-capture", {
        channelCount: 1,
      });
      this.captureWorklet = worklet;
      if (manual) {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        worklet.port.postMessage("mute");
      }

      const player = new RealtimeAudioPlayer((outputLevel) => {
        if (!isCurrent()) return;
        if (this.snapshot.phase === "speaking") this.publishLevel(outputLevel);
      });
      this.player = player;

      const projectWords = this.bridge?.getContext().projectWords ?? [];
      const keyterms = [
        ...clientSettings.speechCustomWords.map(({ term }) => term),
        ...projectWords.map(({ term }) => term),
      ];
      // Resume recent session history within xAI's 30-minute window.
      const resumeId =
        this.lastConversationId && Date.now() - this.lastConversationAt < 29 * 60_000
          ? this.lastConversationId
          : undefined;

      const connection = createGrokRealtimeConnection({
        url: session.url,
        token: Redacted.value(session.token),
        conversationId: resumeId,
        resolve: m,
        config: {
          voice,
          instructions: buildInstructions(this.bridge, settings.instructions),
          speed: settings.speed,
          turnDetection: settings.turnDetection,
          reasoningEffort: settings.reasoningEffort,
          webSearch: settings.webSearch,
          xSearch: settings.xSearch,
          language: clientSettings.speechLanguage,
          keyterms,
          tools: buildBridgeTools(() => this.bridge),
        },
        onPhaseChange: (phase) => {
          if (!isCurrent()) return;
          this.publish({ ...this.snapshot, phase, error: null });
          if (phase !== "listening" && phase !== "speaking") this.publishLevel(0);
        },
        onAudio: (samples) => {
          if (!isCurrent()) return;
          player.enqueue(samples);
        },
        onInterrupt: () => {
          if (!isCurrent()) return;
          player.flush();
        },
        onTranscript: (transcript) => {
          if (!isCurrent()) return;
          this.publish({ ...this.snapshot, transcript });
        },
        onConversationId: (id) => {
          this.lastConversationId = id;
          this.lastConversationAt = Date.now();
        },
        onActiveToolChange: (activeTool) => {
          if (!isCurrent()) return;
          this.publish({ ...this.snapshot, activeTool });
        },
        onError: (message) => {
          if (!isCurrent()) return;
          this.publish({ ...this.snapshot, error: message });
        },
        onClose: (unexpected, reason) => {
          if (!isCurrent()) return;
          this.teardownResources();
          if (unexpected) {
            this.publish({
              ...this.snapshot,
              phase: "error",
              activeTool: null,
              error: reason || m(msg("Grok Voice connection closed unexpectedly.")),
            });
          } else {
            this.publish(IDLE_SNAPSHOT);
          }
        },
      });
      this.connection = connection;

      worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | number>) => {
        if (!isCurrent()) return;
        if (typeof data === "number") {
          if (this.snapshot.phase !== "speaking" && !this.snapshot.muted && this.snapshot.talking) {
            this.publishLevel(data);
          }
          return;
        }
        if (!this.snapshot.muted && this.snapshot.talking) {
          connection.sendPcm16(new Uint8Array(data));
        }
      };

      for (const track of mediaStream.getTracks()) {
        track.addEventListener(
          "ended",
          () => {
            if (!isCurrent()) return;
            this.teardownResources();
            this.publish({
              ...this.snapshot,
              phase: "error",
              activeTool: null,
              error: m(msg("The microphone disconnected.")),
            });
          },
          { once: true },
        );
      }

      captureContext.createMediaStreamSource(mediaStream).connect(worklet);
      worklet.connect(captureContext.destination);
      await captureContext.resume();
    } catch (error) {
      if (!isCurrent()) return;
      this.teardownResources();
      const message = isRealtimeSpeechError(error)
        ? error.message
        : error instanceof DOMException && error.name === "NotAllowedError"
          ? m(msg("Allow microphone access to use Grok Voice."))
          : error instanceof Error && error.message
            ? error.message
            : m(msg("Could not start Grok Voice."));
      this.publish({
        ...IDLE_SNAPSHOT,
        phase: "error",
        error: message,
      });
    }
  }

  toggleMute(): void {
    if (!this.connection || this.snapshot.phase === "idle" || this.snapshot.phase === "error") {
      return;
    }
    const muted = !this.snapshot.muted;
    const captureActive = !muted && this.snapshot.talking;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
    this.captureWorklet?.port.postMessage(captureActive ? "unmute" : "mute");
    if (muted) this.publishLevel(0);
    this.publish({ ...this.snapshot, muted });
  }

  /** Manual push-to-talk: starts capturing a turn and interrupts any active playback. */
  startManualTurn(): void {
    if (
      !this.connection ||
      this.snapshot.turnDetection !== "manual" ||
      this.snapshot.talking ||
      this.snapshot.muted
    ) {
      return;
    }
    this.player?.flush();
    this.connection.clearAudio();
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
    this.captureWorklet?.port.postMessage("unmute");
    this.publish({ ...this.snapshot, talking: true, phase: "listening" });
  }

  /** Manual push-to-talk: commits the recorded audio buffer and asks Grok to respond. */
  finishManualTurn(): void {
    if (!this.connection || this.snapshot.turnDetection !== "manual" || !this.snapshot.talking) {
      return;
    }
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
    this.captureWorklet?.port.postMessage("mute");
    this.publishLevel(0);
    this.connection.commitAudio();
    this.publish({ ...this.snapshot, talking: false, phase: "thinking" });
  }

  interrupt(): void {
    this.connection?.interrupt();
    this.player?.flush();
    this.publishLevel(0);
  }

  sendText(text: string): void {
    this.connection?.sendText(text);
  }

  stop(): void {
    this.sessionRunId += 1;
    this.teardownResources();
    this.publish(IDLE_SNAPSHOT);
  }

  dismissError(): void {
    if (this.snapshot.phase === "error") this.publish(IDLE_SNAPSHOT);
  }

  private teardownResources(): void {
    this.abortController?.abort();
    this.abortController = null;
    this.connection?.close();
    this.connection = null;
    this.captureWorklet?.disconnect();
    this.captureWorklet?.port.close();
    this.captureWorklet = null;
    this.mediaStream?.getTracks().forEach((track) => track.stop());
    this.mediaStream = null;
    void this.captureContext?.close().catch(() => {});
    this.captureContext = null;
    this.player?.close();
    this.player = null;
    this.publishLevel(0);
  }

  private publish(snapshot: RealtimeSpeechSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }

  private publishLevel(level: number): void {
    if (level === this.level) return;
    this.level = level;
    for (const listener of this.levelListeners) listener();
  }
}

export const realtimeSpeechController = new RealtimeSpeechController();
