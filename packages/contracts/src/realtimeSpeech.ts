import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const RealtimeSpeechProvider = Schema.Literals(["xai"]);
export type RealtimeSpeechProvider = typeof RealtimeSpeechProvider.Type;

export const REALTIME_SPEECH_LABELS = {
  off: "Off",
  xai: "Grok Voice",
} as const;

export const GROK_REALTIME_MODELS = [
  { id: "grok-voice-latest", name: "Grok Voice (Latest)" },
  { id: "grok-voice-3.0", name: "Grok Voice 3.0" },
] as const;

export const DEFAULT_GROK_REALTIME_MODEL = "grok-voice-latest";
export const DEFAULT_GROK_REALTIME_VOICE = "eve";

export const RealtimeSpeechModelId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/i),
);
export type RealtimeSpeechModelId = typeof RealtimeSpeechModelId.Type;

export const RealtimeSpeechTurnDetection = Schema.Literals(["server_vad", "manual"]);
export type RealtimeSpeechTurnDetection = typeof RealtimeSpeechTurnDetection.Type;

export const RealtimeSpeechReasoningEffort = Schema.Literals(["high", "none"]);
export type RealtimeSpeechReasoningEffort = typeof RealtimeSpeechReasoningEffort.Type;

export const RealtimeSpeechSettings = Schema.Struct({
  provider: Schema.Literals(["off", "xai"]),
  environmentId: Schema.NullOr(EnvironmentId),
  model: Schema.String.check(Schema.isMaxLength(128)),
  voice: Schema.String.check(Schema.isMaxLength(160)),
  speed: Schema.Number.check(Schema.isBetween({ minimum: 0.7, maximum: 1.5 })),
  turnDetection: RealtimeSpeechTurnDetection,
  reasoningEffort: RealtimeSpeechReasoningEffort,
  webSearch: Schema.Boolean,
  xSearch: Schema.Boolean,
  instructions: Schema.String.check(Schema.isMaxLength(10_000)),
});
export type RealtimeSpeechSettings = typeof RealtimeSpeechSettings.Type;

const DEFAULT_REALTIME_SPEECH_SETTINGS: RealtimeSpeechSettings = {
  provider: "off",
  environmentId: null,
  model: DEFAULT_GROK_REALTIME_MODEL,
  voice: DEFAULT_GROK_REALTIME_VOICE,
  speed: 1,
  turnDetection: "server_vad",
  reasoningEffort: "high",
  webSearch: false,
  xSearch: false,
  instructions: "",
};

export const RealtimeSpeechPreference = RealtimeSpeechSettings.pipe(
  Schema.withDecodingDefault(Effect.succeed(DEFAULT_REALTIME_SPEECH_SETTINGS)),
);

export const RealtimeSpeechSessionRequest = Schema.Struct({
  model: Schema.optionalKey(RealtimeSpeechModelId),
});
export type RealtimeSpeechSessionRequest = typeof RealtimeSpeechSessionRequest.Type;

export const RealtimeSpeechSession = Schema.Struct({
  token: Schema.RedactedFromValue(TrimmedNonEmptyString),
  expiresAt: Schema.Finite,
  url: Schema.String,
  model: Schema.String,
});
export type RealtimeSpeechSession = typeof RealtimeSpeechSession.Type;

// Provider failures can carry credential details. Keep the cause out of HTTP responses.
const RealtimeSpeechErrorCause = Schema.optionalKey(Schema.Never).pipe(
  Schema.decodeTo(
    Schema.optionalKey(Schema.Unknown),
    SchemaTransformation.transformOptional<unknown, never>({
      decode: Option.none,
      encode: Option.none,
    }),
  ),
);

export class RealtimeSpeechError extends Schema.TaggedError<RealtimeSpeechError>()(
  "RealtimeSpeechError",
  {
    provider: RealtimeSpeechProvider,
    cause: RealtimeSpeechErrorCause,
    reason: Schema.Literals([
      "missing-key",
      "key-changed",
      "unreadable-key",
      "rejected-key",
      "rate-limit",
      "unavailable",
    ]),
  },
  { httpApiStatus: 422 },
) {
  override get message() {
    switch (this.reason) {
      case "missing-key":
        return "Add your xAI API key in Settings → Voice.";
      case "key-changed":
        return "The xAI API key changed before the voice session started. Try again.";
      case "unreadable-key":
        return "Couldn’t read the xAI API key. Unlock the vault on the selected environment or update the key in Settings → Voice.";
      case "rejected-key":
        return "xAI rejected this API key. Check its permissions and billing in Settings → Voice.";
      case "rate-limit":
        return "xAI reached a usage limit. Check the account’s quota or try again later.";
      case "unavailable":
        return "Couldn’t start a Grok voice session right now. Try again later.";
    }
  }
}
