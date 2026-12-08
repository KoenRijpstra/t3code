import {
  configuredSecretSources,
  secretRequestReference,
} from "@t3tools/client-runtime/secret-request";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import {
  getCloudSpeechKeys,
  getSpeechSynthesisModels,
  setCloudSpeechKey,
} from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  CLOUD_SPEECH_PROVIDER_NAMES,
  CloudSpeechApiKey,
  DEFAULT_GROK_REALTIME_MODEL,
  GROK_REALTIME_MODELS,
  READ_ALOUD_SPEEDS,
  REALTIME_SPEECH_LABELS,
  isSecretReference,
  type EnvironmentId,
  type RealtimeSpeechReasoningEffort,
  type RealtimeSpeechSettings,
  type RealtimeSpeechTurnDetection,
  type SecretProviderId,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { KeyRoundIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { realtimeSpeechController } from "../../speech/realtimeSpeech";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CatalogCombobox } from "./CatalogCombobox";
import { useCloudRead } from "./CloudVoiceConfiguration";
import { SecretInput } from "./SecretInput";
import { SecretSourceSelect } from "./SecretSourceInput";
import { SpeechProviderIcon } from "./SpeechProviderIcon";
import { SettingsRow, SettingsSearchTarget, SettingsSection } from "./settingsLayout";

const isApiKey = Schema.is(CloudSpeechApiKey);

function GrokRealtimeKeyDialog({
  environment,
  active,
  onEnable,
  close,
}: {
  environment: Pick<EnvironmentPresentation, "environmentId" | "label" | "serverConfig">;
  active: boolean;
  onEnable: () => void;
  close: () => void;
}) {
  const id = environment.environmentId;
  const company = CLOUD_SPEECH_PROVIDER_NAMES.xai;
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const prepared = Option.getOrNull(usePreparedConnection(id));
  const canUse = useEnvironmentScope(id, AuthOrchestrationOperateScope);
  const canManage = useEnvironmentScope(id, AuthSettingsWriteScope);
  const [presence, refresh] = useCloudRead(canUse ? prepared : null, getCloudSpeechKeys);
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saved = AsyncResult.isSuccess(presence) ? presence.value?.xai : undefined;
  const existing = environment.serverConfig?.settings?.cloudSpeechCredentials?.xai;
  const sources =
    hasFeatureFlag(environment.serverConfig, "secretProviders") &&
    environment.serverConfig?.secretReferences
      ? configuredSecretSources(environment.serverConfig.settings?.secretProviders ?? {}, messages)
      : [];
  const reference =
    isSecretReference(existing) && sources.some((entry) => entry.id === existing.provider)
      ? existing
      : null;
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(reference?.provider ?? null);
  const [draft, setDraft] = useState(reference?.reference ?? "");
  const source = sources.find((entry) => entry.id === sourceId);
  const credential =
    sourceId !== null
      ? source && secretRequestReference(source, draft)
      : isApiKey(draft.trim())
        ? draft.trim()
        : undefined;
  const connected = canUse && prepared !== null;
  const editingKey = canManage && saved !== undefined && (active || !saved);

  const saveKey = async (value: SettingsSecretValue | null, thenEnable: boolean) => {
    if (!connected || !canManage || busy) return;
    setError("");
    setBusy(true);
    try {
      await runEnvironmentSpeech(setCloudSpeechKey(prepared, "xai", value));
      refresh();
      if (thenEnable) onEnable();
      close();
    } catch {
      setError(gt`Couldn’t save this change. Check your connection and try again.`);
    }
    setBusy(false);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {remove
              ? gt`Remove the ${{ company }} key?`
              : active
                ? gt`Manage ${{ company }} key`
                : gt`Use Grok Voice for speech-to-speech?`}
          </DialogTitle>
          <DialogDescription>
            {remove ? (
              <T>
                Everyone using <Var>{company}</Var> for voice on{" "}
                <strong className="font-medium text-foreground">
                  <Var>{environment.label}</Var>
                </strong>{" "}
                will lose access.
              </T>
            ) : (
              <T>
                Live voice sessions connect directly to <Var>{company}</Var> using short-lived
                tokens minted by{" "}
                <strong className="font-medium text-foreground">
                  <Var>{environment.label}</Var>
                </strong>
                . The API key stays on the environment and is shared with dictation and read aloud.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        {!remove && (
          <DialogPanel>
            {!connected ? (
              <p>
                <T>
                  Connect to <Var>{environment.label}</Var> to continue.
                </T>
              </p>
            ) : AsyncResult.isFailure(presence) && saved === undefined ? (
              <Button size="sm" variant="outline" onClick={refresh}>
                <T>Retry loading API key</T>
              </Button>
            ) : saved === undefined ? (
              <p role="status">
                <T>Checking for an API key…</T>
              </p>
            ) : editingKey ? (
              <form
                id={formId}
                className="grid gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (credential !== undefined) void saveKey(credential, !active);
                }}
              >
                <Label htmlFor="realtime-speech-xai-key">
                  <T>API key</T>
                </Label>
                <div className="flex min-w-0 items-start gap-2">
                  {sources.length > 0 && (
                    <SecretSourceSelect
                      value={sourceId}
                      sources={sources}
                      label={gt`${{ company }} API key`}
                      disabled={busy}
                      onValueChange={(next) => {
                        setSourceId(next);
                        setDraft("");
                        setError("");
                      }}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    {sourceId !== null ? (
                      <Input
                        key={sourceId}
                        id="realtime-speech-xai-key"
                        aria-label={gt`${{ company }} API key reference`}
                        autoFocus
                        placeholder={source?.referencePlaceholder}
                        value={draft}
                        disabled={busy}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) => setDraft(event.target.value)}
                      />
                    ) : (
                      <SecretInput
                        id="realtime-speech-xai-key"
                        aria-label={gt`${{ company }} API key`}
                        autoFocus
                        placeholder={gt`Enter API key`}
                        value={draft}
                        configured={saved}
                        disabled={busy}
                        maxLength={4096}
                        onChange={(event) => setDraft(event.target.value)}
                      />
                    )}
                  </div>
                </div>
                {draft.trim() && !credential ? (
                  <p className="text-sm text-muted-foreground">
                    {source?.invalidReferenceMessage ??
                      gt`Enter an API key, not a URL or secret reference.`}
                  </p>
                ) : active ? (
                  <p className="text-sm text-muted-foreground">
                    {gt`Updating the key keeps Grok Voice enabled.`}
                  </p>
                ) : null}
              </form>
            ) : !saved ? (
              <p>
                <T>
                  Ask an administrator on <Var>{environment.label}</Var> to add an API key.
                </T>
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>
                  Uses the API key saved on <Var>{environment.label}</Var>. This choice applies only
                  to this device.
                </T>
              </p>
            )}
          </DialogPanel>
        )}
        {error && (
          <p className="px-6 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          {connected && canManage && saved && active && !remove && (
            <div className="sm:mr-auto">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setRemove(true)}
              >
                <T>Remove key…</T>
              </Button>
            </div>
          )}
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={close}>
            <T>Cancel</T>
          </Button>
          {connected &&
            (remove ? (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => void saveKey(null, false)}
              >
                <T>Remove key</T>
              </Button>
            ) : editingKey ? (
              <Button type="submit" form={formId} size="sm" disabled={busy || !credential}>
                {active ? gt`Save key` : gt`Save and enable`}
              </Button>
            ) : saved && !active ? (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onEnable();
                  close();
                }}
              >
                <T>Use Grok Voice</T>
              </Button>
            ) : null)}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function RealtimeSpeechSettingsSection() {
  const gt = useGT();
  const speedFormat = new Intl.NumberFormat(useFormattingLocale());
  const settings = useClientSettings((value) => value.realtimeSpeech);
  const { environments } = useEnvironments();
  const prepared = Option.getOrNull(usePreparedConnection(settings.environmentId));
  const [pendingEnvironmentId, setPendingEnvironmentId] = useState<EnvironmentId | null>(null);
  const [voicesVersion, setVoicesVersion] = useState(0);
  const [voices, setVoices] = useState<ReadonlyArray<{ id: string; name: string }>>([]);

  const enabled = settings.provider === "xai" && settings.environmentId !== null;
  const [keys, refreshKeys] = useCloudRead(enabled ? prepared : null, getCloudSpeechKeys);
  const keyMissing =
    enabled && AsyncResult.isSuccess(keys) && !keys.waiting && keys.value?.xai === false;

  const change = (patch: Partial<RealtimeSpeechSettings>) => {
    void updateClientSettings({ realtimeSpeech: { ...settings, ...patch } });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the xAI voice roster from the selected environment when Grok Voice is active
  useEffect(() => {
    if (!enabled || !prepared || voicesVersion < 0) return;
    const abort = new AbortController();
    void runEnvironmentSpeech(getSpeechSynthesisModels(prepared, "xai"), {
      signal: abort.signal,
    }).then(
      (catalog) => {
        if (abort.signal.aborted) return;
        const entry = catalog.models[0];
        const list = (entry?.voices ?? []).map((voice) => ({
          id: voice,
          name: entry?.voiceNames?.[voice] ?? voice,
        }));
        setVoices(list);
      },
      () => {
        if (!abort.signal.aborted) setVoices([]);
      },
    );
    return () => abort.abort();
  }, [enabled, prepared, voicesVersion]);

  const realtimeEnvironments = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.realtimeVoice !== false,
  );
  const selectedEnvironment = environments.find(
    (entry) => entry.environmentId === settings.environmentId,
  );
  const pendingEnvironment = environments.find(
    (entry) => entry.environmentId === pendingEnvironmentId,
  );
  const source = enabled ? `xai:${settings.environmentId}` : "off";
  const activeModel = settings.model || DEFAULT_GROK_REALTIME_MODEL;
  const activeModelLabel =
    GROK_REALTIME_MODELS.find((entry) => entry.id === activeModel)?.name ?? activeModel;

  return (
    <SettingsSection id="realtime-speech-section" title={gt`Speech-to-speech`}>
      <SettingsSearchTarget id="realtime-speech">
        <SettingsRow
          title={gt`Voice conversation`}
          description={
            keyMissing ? (
              <span className="text-destructive">
                {selectedEnvironment
                  ? gt`${{ environment: selectedEnvironment.label }} has no xAI API key. Add one with the key button.`
                  : gt`This environment has no xAI API key. Add one with the key button.`}
              </span>
            ) : (
              gt`Talk with Grok in real time from the composer. Grok can listen, speak back, and send instructions to your active thread agent.`
            )
          }
          control={
            <div className="flex min-w-0 items-center gap-1.5">
              <Select
                value={source}
                onValueChange={(value) => {
                  if (!value) return;
                  if (value === "off") {
                    realtimeSpeechController.stop();
                    change({ provider: "off", environmentId: null });
                    return;
                  }
                  const envId = value.slice("xai:".length) as EnvironmentId;
                  const target = environments.find((entry) => entry.environmentId === envId);
                  if (!target) return;
                  setPendingEnvironmentId(target.environmentId);
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={gt`Speech-to-speech provider`}
                  className="w-auto min-w-0 max-w-72"
                >
                  <SelectValue>
                    <span className="flex min-w-0 items-center gap-2">
                      <SpeechProviderIcon provider={enabled ? "xai" : "off"} />
                      <span className="truncate">
                        {enabled ? (
                          <T>
                            <Var>{REALTIME_SPEECH_LABELS.xai}</Var>{" "}
                            <span className="text-muted-foreground">
                              via{" "}
                              <Var>{selectedEnvironment?.label ?? gt`unavailable environment`}</Var>
                            </span>
                          </T>
                        ) : (
                          gt({ context: "speech-to-speech disabled" })`Off`
                        )}
                      </span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="off">
                    <span className="flex items-center gap-2">
                      <SpeechProviderIcon provider="off" />
                      {gt({ context: "speech-to-speech disabled" })`Off`}
                    </span>
                  </SelectItem>
                  {realtimeEnvironments.length > 0 && (
                    <SelectGroup>
                      <SelectGroupLabel>
                        <T>Grok Voice via</T>
                      </SelectGroupLabel>
                      {realtimeEnvironments.map((environment) => (
                        <SelectItem
                          key={environment.environmentId}
                          value={`xai:${environment.environmentId}`}
                          aria-label={gt`Grok Voice via ${{ environment: environment.label }}`}
                        >
                          <span className="flex items-center gap-2">
                            <SpeechProviderIcon provider="xai" />
                            {environment.label}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {enabled && !selectedEnvironment && (
                    <SelectItem value={source}>{gt`Chosen environment (unavailable)`}</SelectItem>
                  )}
                </SelectPopup>
              </Select>
              {enabled && selectedEnvironment && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                        aria-label={gt`Manage xAI key`}
                        onClick={() => setPendingEnvironmentId(selectedEnvironment.environmentId)}
                      >
                        <KeyRoundIcon aria-hidden className="size-4" />
                      </Button>
                    }
                  />
                  <TooltipPopup>
                    <T>Manage key</T>
                  </TooltipPopup>
                </Tooltip>
              )}
            </div>
          }
        />
      </SettingsSearchTarget>

      {pendingEnvironment && (
        <GrokRealtimeKeyDialog
          key={pendingEnvironment.environmentId}
          environment={pendingEnvironment}
          active={enabled && settings.environmentId === pendingEnvironment.environmentId}
          onEnable={() =>
            change({
              provider: "xai",
              environmentId: pendingEnvironment.environmentId,
            })
          }
          close={() => {
            setPendingEnvironmentId(null);
            setVoicesVersion((value) => value + 1);
            refreshKeys();
          }}
        />
      )}

      {enabled ? (
        <>
          <SettingsRow
            title={gt({ context: "speech-to-speech model setting" })`Model`}
            description={gt`The xAI realtime voice model used for speech-to-speech conversations.`}
            control={
              <Select
                value={activeModel}
                onValueChange={(value) => {
                  if (value) change({ model: value });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Grok Voice model`} className="w-56">
                  <SelectValue>{activeModelLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {GROK_REALTIME_MODELS.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            title={gt({ context: "the speaker voice used for speech-to-speech" })`Voice`}
            description={gt`Built-in xAI voice or custom voice ID.`}
            control={
              <div className="w-64 max-w-full">
                {voices.length > 0 ? (
                  <CatalogCombobox
                    items={[{ id: "", name: gt({ context: "default voice" })`Default` }, ...voices]}
                    value={settings.voice}
                    onChange={(voice) => {
                      if (voice !== settings.voice) change({ voice });
                    }}
                    label={gt`Grok Voice speaker`}
                    placeholder={gt`Search voices`}
                    empty={<T>No voice matches.</T>}
                    showIds={false}
                  />
                ) : (
                  <Input
                    aria-label={gt`Grok Voice speaker`}
                    placeholder="eve"
                    value={settings.voice}
                    onChange={(event) => change({ voice: event.target.value })}
                  />
                )}
              </div>
            }
          />
          <SettingsRow
            title={gt`Speed`}
            description={gt`Spoken playback speed for Grok’s replies.`}
            control={
              <Select
                value={String(settings.speed)}
                onValueChange={(value) => {
                  if (value) change({ speed: Number(value) });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Grok Voice speed`}>
                  <SelectValue>{speedFormat.format(settings.speed)}×</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {READ_ALOUD_SPEEDS.map((speed) => (
                    <SelectItem key={speed} value={String(speed)}>
                      {speedFormat.format(speed)}×
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            title={gt`Turn detection`}
            description={
              settings.turnDetection === "server_vad"
                ? gt`Automatically detects when you finish speaking and lets you interrupt mid-reply.`
                : gt`Press Speak to capture a turn and Send when you finish.`
            }
            control={
              <Select
                value={settings.turnDetection}
                onValueChange={(value) => {
                  if (value === "server_vad" || value === "manual") {
                    change({ turnDetection: value as RealtimeSpeechTurnDetection });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Turn detection mode`} className="w-56">
                  <SelectValue>
                    {settings.turnDetection === "server_vad"
                      ? gt`Hands-free (Auto VAD)`
                      : gt`Push to talk`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="server_vad">{gt`Hands-free (Auto VAD)`}</SelectItem>
                  <SelectItem value="manual">{gt`Push to talk`}</SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            title={gt`Reasoning`}
            description={gt`High gives better multi-step answers and tool use; None responds faster.`}
            control={
              <Select
                value={settings.reasoningEffort}
                onValueChange={(value) => {
                  if (value === "high" || value === "none") {
                    change({ reasoningEffort: value as RealtimeSpeechReasoningEffort });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Reasoning effort`}>
                  <SelectValue>
                    {settings.reasoningEffort === "high"
                      ? gt({ context: "reasoning effort level" })`High`
                      : gt({ context: "reasoning effort level" })`None`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="high">
                    {gt({ context: "reasoning effort level" })`High`}
                  </SelectItem>
                  <SelectItem value="none">
                    {gt({ context: "reasoning effort level" })`None`}
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            title={gt`Web search`}
            description={gt`Let Grok search the web during voice conversations.`}
            control={
              <Switch
                aria-label={gt`Enable web search in Grok Voice`}
                checked={settings.webSearch}
                onCheckedChange={(webSearch) => change({ webSearch })}
              />
            }
          />
          <SettingsRow
            title={gt`X search`}
            description={gt`Let Grok search posts on X during voice conversations.`}
            control={
              <Switch
                aria-label={gt`Enable X search in Grok Voice`}
                checked={settings.xSearch}
                onCheckedChange={(xSearch) => change({ xSearch })}
              />
            }
          />
          <SettingsRow
            title={gt`Custom instructions`}
            description={gt`Optional guidance appended to Grok’s voice system prompt.`}
          >
            <div className="mt-3 pb-2">
              <Textarea
                aria-label={gt`Grok Voice custom instructions`}
                maxLength={10_000}
                rows={3}
                placeholder={gt`For example: Keep responses under two sentences unless I ask for details.`}
                value={settings.instructions}
                onChange={(event) => change({ instructions: event.target.value })}
              />
            </div>
          </SettingsRow>
        </>
      ) : null}
    </SettingsSection>
  );
}
