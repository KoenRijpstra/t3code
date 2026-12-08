import { T, useGT } from "gt-react";
import {
  AudioLinesIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CornerDownLeftIcon,
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
  RotateCcwIcon,
  SendHorizontalIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type PointerEvent } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { realtimeSpeechController } from "../../speech/realtimeSpeech";
import { SpeechProviderIcon } from "../settings/SpeechProviderIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { ComposerBanner } from "./ComposerBanner";
import { VoiceWaveform } from "./VoiceInputPill";

const keepFocus = (event: PointerEvent) => event.preventDefault();

function formatElapsed(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function ComposerRealtimeSpeechButton(props: {
  disabled?: boolean;
  onBeforeStart?: () => void;
}) {
  const gt = useGT();
  const settings = useClientSettings((value) => value.realtimeSpeech);
  const snapshot = useSyncExternalStore(
    realtimeSpeechController.subscribe,
    realtimeSpeechController.getSnapshot,
  );
  if (settings.provider !== "xai" || settings.environmentId === null) return null;
  if (snapshot.phase !== "idle" && snapshot.phase !== "error") return null;
  const label = gt`Start Grok voice conversation`;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          disabled={props.disabled}
          onPointerDown={keepFocus}
          onClick={() => {
            if (props.disabled) return;
            props.onBeforeStart?.();
            void realtimeSpeechController.start();
          }}
          className="shrink-0"
        >
          <AudioLinesIcon />
        </Button>
      }
      label={label}
    />
  );
}

/** Tucked above the composer while a Grok speech-to-speech session is active. */
export function RealtimeSpeechBar(props: { onInsertText?: (text: string) => void }) {
  const gt = useGT();
  const snapshot = useSyncExternalStore(
    realtimeSpeechController.subscribe,
    realtimeSpeechController.getSnapshot,
  );
  const level = useSyncExternalStore(
    realtimeSpeechController.subscribeLevel,
    realtimeSpeechController.getLevel,
  );
  const [showTranscript, setShowTranscript] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const active = snapshot.phase !== "idle" && snapshot.phase !== "error";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the visible session timer while a live Grok Voice call is open
  useEffect(() => {
    if (!active || !snapshot.startedAt) return;
    const startedAt = snapshot.startedAt;
    const update = () =>
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [active, snapshot.startedAt]);

  if (snapshot.phase === "idle") return null;

  if (snapshot.phase === "error") {
    return (
      <ComposerBanner.Attachment className="transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none">
        <ComposerBanner.Root role="alert" variant="error" aria-label={gt`Grok Voice error`}>
          <ComposerBanner.Row>
            <ComposerBanner.Content className="gap-2">
              <SpeechProviderIcon provider="xai" />
              <span className="min-w-0 truncate text-destructive">
                {snapshot.error ?? gt`Grok Voice session failed.`}
              </span>
            </ComposerBanner.Content>
            <ComposerBanner.Actions className="flex-nowrap">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void realtimeSpeechController.start()}
              >
                <RotateCcwIcon />
                <T>Retry</T>
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Dismiss Grok Voice error`}
                onClick={() => realtimeSpeechController.dismissError()}
              >
                <XIcon />
              </Button>
            </ComposerBanner.Actions>
          </ComposerBanner.Row>
        </ComposerBanner.Root>
      </ComposerBanner.Attachment>
    );
  }

  const statusText = snapshot.activeTool
    ? gt`Running ${{ tool: snapshot.activeTool }}…`
    : snapshot.phase === "connecting"
      ? gt`Connecting to Grok…`
      : snapshot.phase === "speaking"
        ? gt`Grok is speaking`
        : snapshot.phase === "thinking"
          ? gt`Grok is thinking…`
          : snapshot.muted
            ? gt`Muted`
            : snapshot.turnDetection === "manual" && !snapshot.talking
              ? gt`Ready, press Speak`
              : gt`Listening`;

  const latestAssistant = [...snapshot.transcript]
    .reverse()
    .find((entry) => entry.role === "assistant" && entry.text.trim().length > 0);
  const manual = snapshot.turnDetection === "manual";
  const muteLabel = snapshot.muted ? gt`Unmute microphone` : gt`Mute microphone`;
  const transcriptLabel = showTranscript ? gt`Hide transcript` : gt`Show transcript`;

  return (
    <ComposerBanner.Attachment className="transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none">
      <ComposerBanner.Root role="toolbar" aria-label={gt`Grok Voice conversation`}>
        <ComposerBanner.Row>
          <ComposerBanner.Content className="gap-2">
            {snapshot.phase === "connecting" || snapshot.phase === "thinking" ? (
              <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
            ) : (
              <SpeechProviderIcon provider="xai" />
            )}
            <span className="min-w-0 truncate py-1 font-medium [text-box:trim-both_cap_alphabetic]">
              {statusText}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatElapsed(elapsedSeconds)}
            </span>
            {snapshot.error ? (
              <Badge variant="error" size="sm">
                {snapshot.error}
              </Badge>
            ) : null}
          </ComposerBanner.Content>
          <ComposerBanner.Actions className="flex-nowrap">
            <div className="flex w-14 items-center">
              <VoiceWaveform level={snapshot.muted ? 0 : level} />
            </div>
            {manual && snapshot.phase !== "connecting" ? (
              snapshot.talking ? (
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onPointerDown={keepFocus}
                  onClick={() => realtimeSpeechController.finishManualTurn()}
                >
                  <SendHorizontalIcon />
                  <T>Send</T>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={snapshot.muted}
                  onPointerDown={keepFocus}
                  onClick={() => realtimeSpeechController.startManualTurn()}
                >
                  <MicIcon />
                  <T>Speak</T>
                </Button>
              )
            ) : null}
            {snapshot.phase === "speaking" ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Interrupt Grok`}
                    onPointerDown={keepFocus}
                    onClick={() => realtimeSpeechController.interrupt()}
                  >
                    <SquareIcon className="fill-current" />
                  </Button>
                }
                label={gt`Interrupt Grok`}
              />
            ) : null}
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant={snapshot.muted ? "secondary" : "ghost"}
                  aria-label={muteLabel}
                  aria-pressed={snapshot.muted}
                  onPointerDown={keepFocus}
                  onClick={() => realtimeSpeechController.toggleMute()}
                >
                  {snapshot.muted ? <MicOffIcon /> : <MicIcon />}
                </Button>
              }
              label={muteLabel}
            />
            {snapshot.transcript.length > 0 ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={transcriptLabel}
                    aria-expanded={showTranscript}
                    onPointerDown={keepFocus}
                    onClick={() => setShowTranscript((open) => !open)}
                  >
                    {showTranscript ? <ChevronUpIcon /> : <ChevronDownIcon />}
                  </Button>
                }
                label={transcriptLabel}
              />
            ) : null}
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="destructive-outline"
                  aria-label={gt`End Grok voice conversation`}
                  onPointerDown={keepFocus}
                  onClick={() => realtimeSpeechController.stop()}
                >
                  <PhoneOffIcon />
                </Button>
              }
              label={gt`End Grok voice conversation`}
            />
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
        {showTranscript && snapshot.transcript.length > 0 ? (
          <div className="mt-1 border-t border-border/50 px-2 pt-1.5 pb-1">
            <div className="max-h-36 space-y-1.5 overflow-y-auto text-xs leading-relaxed">
              {snapshot.transcript.slice(-12).map((entry) => (
                <div key={entry.id} className="flex items-start gap-2">
                  <span className="w-12 shrink-0 font-medium text-muted-foreground">
                    {entry.role === "user" ? gt`You` : entry.role === "tool" ? gt`Tool` : "Grok"}
                  </span>
                  <span className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words text-foreground/90">
                    {entry.text}
                  </span>
                </div>
              ))}
            </div>
            {latestAssistant && props.onInsertText ? (
              <div className="mt-1.5 flex justify-end">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => props.onInsertText?.(latestAssistant.text)}
                >
                  <CornerDownLeftIcon />
                  <T>Insert latest into draft</T>
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
