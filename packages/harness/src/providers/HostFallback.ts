import path from "node:path";

import {
  getAgentDir,
  readStoredCredential,
} from "@earendil-works/pi-coding-agent";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";

import type { ProviderSecret } from "../vault/CredentialVault.ts";
import {
  ANTHROPIC_PROVIDER,
  isMeteredAnthropicKey,
  isOAuthToken,
} from "./AnthropicGuard.ts";

export const HOST_AUTH_FILE = "auth.json";

export const HostRefusal = Schema.Literals([
  "anthropic_oauth",
  "host_oauth",
  "anthropic_unmetered",
  "subscription_token",
  "not_literal",
  "malformed",
]);

export type HostRefusal = typeof HostRefusal.Type;

export const HostEntry = Schema.Struct({
  providerId: Schema.String,
  type: Schema.Literals(["api_key", "oauth"]),
  refusal: Schema.OptionFromNullOr(HostRefusal),
});

export type HostEntry = typeof HostEntry.Type;

const StoredApiKey = Schema.Struct({
  type: Schema.Literal("api_key"),
  key: Schema.String,
});

const StoredOAuth = Schema.Struct({
  type: Schema.Literal("oauth"),
  access: Schema.String,
  refresh: Schema.String,
  expires: Schema.Finite,
});

const decodeStored = Schema.decodeUnknownOption(
  Schema.Union([StoredApiKey, StoredOAuth])
);

export const isLiteralValue = (value: string): boolean =>
  !value.startsWith("!") && !value.includes("$");

interface Judged {
  readonly entry: HostEntry;
  readonly secret: Option.Option<ProviderSecret>;
}

const refused = (
  providerId: string,
  type: HostEntry["type"],
  refusal: HostRefusal
): Judged => ({
  entry: { providerId, type, refusal: Option.some(refusal) },
  secret: Option.none(),
});

const StoredType = Schema.Struct({
  type: Schema.Literals(["api_key", "oauth"]),
});

const decodeStoredType = Schema.decodeUnknownOption(StoredType);

export const judgeHostCredential = (
  providerId: string,
  raw: unknown
): Judged => {
  const stored = decodeStored(raw);

  if (Option.isNone(stored)) {
    return refused(
      providerId,
      Option.match(decodeStoredType(raw), {
        onNone: () => "api_key",
        onSome: (found) => found.type,
      }),
      "malformed"
    );
  }

  const credential = stored.value;

  if (credential.type === "oauth") {
    if (providerId === ANTHROPIC_PROVIDER) {
      return refused(providerId, "oauth", "anthropic_oauth");
    }

    if (isOAuthToken(credential.access) || isOAuthToken(credential.refresh)) {
      return refused(providerId, "oauth", "subscription_token");
    }

    return refused(providerId, "oauth", "host_oauth");
  }

  if (isOAuthToken(credential.key)) {
    return refused(providerId, "api_key", "subscription_token");
  }

  if (!isLiteralValue(credential.key)) {
    return refused(providerId, "api_key", "not_literal");
  }

  if (
    providerId === ANTHROPIC_PROVIDER &&
    !isMeteredAnthropicKey(credential.key)
  ) {
    return refused(providerId, "api_key", "anthropic_unmetered");
  }

  return {
    entry: { providerId, type: "api_key", refusal: Option.none() },
    secret: Option.some({ _tag: "ApiKey", key: Redacted.make(credential.key) }),
  };
};

export interface HostFallbackOptions {
  readonly agentDir?: string;
}

export class HostFallback extends Context.Service<
  HostFallback,
  {
    readonly agentDir: string;
    entries(
      providerIds: ReadonlyArray<string>
    ): Effect.Effect<ReadonlyArray<HostEntry>>;
    credential(
      providerId: string
    ): Effect.Effect<Option.Option<ProviderSecret>>;
  }
>()("cairn/harness/providers/HostFallback") {
  static readonly layer = (options: HostFallbackOptions = {}) =>
    Layer.sync(HostFallback, () => {
      const agentDir = options.agentDir ?? getAgentDir();
      const authPath = path.join(agentDir, HOST_AUTH_FILE);

      const judged = (providerId: string) =>
        Effect.sync(() =>
          Option.map(
            Option.fromUndefinedOr(readStoredCredential(providerId, authPath)),
            (raw) => judgeHostCredential(providerId, raw)
          )
        );

      return HostFallback.of({
        agentDir,
        entries: (providerIds) =>
          Effect.map(Effect.forEach(providerIds, judged), (all) =>
            all.flatMap((one) =>
              Option.match(one, {
                onNone: () => [],
                onSome: (found) => [found.entry],
              })
            )
          ),
        credential: (providerId) =>
          Effect.map(judged(providerId), (one) =>
            Option.flatMap(one, (found) => found.secret)
          ),
      });
    });
}
