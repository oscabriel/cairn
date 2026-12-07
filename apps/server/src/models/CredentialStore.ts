import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

import type {
  ApiKeyCredential,
  Credential,
  CredentialInfo,
  CredentialStore,
} from "@earendil-works/pi-ai";
import { Option, Schema } from "effect";

import { ANTHROPIC_PROVIDER, isOAuthToken } from "./AnthropicGuard.ts";

export const HIDDEN_PROVIDERS: ReadonlySet<string> = new Set([
  ANTHROPIC_PROVIDER,
  "openai-codex",
]);

export type CredentialRefusal =
  | "hidden_provider"
  | "oauth"
  | "not_literal"
  | "subscription_token"
  | "malformed";

export interface CredentialEntry {
  readonly provider: string;
  readonly type: "api_key" | "oauth" | "unknown";
  readonly refusal: Option.Option<CredentialRefusal>;
}

export interface CredentialVerdict {
  readonly entry: CredentialEntry;
  readonly credential: Option.Option<ApiKeyCredential>;
}

const ApiKeyEntry = Schema.Struct({
  type: Schema.Literal("api_key"),
  key: Schema.String,
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

type ApiKeyEntry = typeof ApiKeyEntry.Type;

const OAuthEntry = Schema.Struct({ type: Schema.Literal("oauth") });

const decodeAuthFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
);

const decodeAuthEntry = Schema.decodeUnknownOption(
  Schema.Union([ApiKeyEntry, OAuthEntry])
);

export const isLiteralValue = (value: string): boolean =>
  !value.startsWith("!") && !value.includes("$");

const refused = (
  provider: string,
  type: CredentialEntry["type"],
  refusal: CredentialRefusal
): CredentialVerdict => ({
  entry: { provider, type, refusal: Option.some(refusal) },
  credential: Option.none(),
});

const judgeApiKey = (
  provider: string,
  entry: ApiKeyEntry
): CredentialVerdict => {
  if (HIDDEN_PROVIDERS.has(provider)) {
    return refused(provider, "api_key", "hidden_provider");
  }

  const envValues = Object.values(entry.env ?? {});

  if (isOAuthToken(entry.key) || envValues.some(isOAuthToken)) {
    return refused(provider, "api_key", "subscription_token");
  }

  if (!isLiteralValue(entry.key) || !envValues.every(isLiteralValue)) {
    return refused(provider, "api_key", "not_literal");
  }

  const credential: ApiKeyCredential =
    entry.env === undefined
      ? { type: "api_key", key: entry.key }
      : { type: "api_key", key: entry.key, env: { ...entry.env } };

  return {
    entry: { provider, type: "api_key", refusal: Option.none() },
    credential: Option.some(credential),
  };
};

export const judgeAuthFile = (text: string): ReadonlyArray<CredentialVerdict> =>
  Option.match(decodeAuthFile(text), {
    onNone: () => [],
    onSome: (entries) =>
      Object.entries(entries).map(([provider, raw]) => {
        const decoded = decodeAuthEntry(raw);

        if (Option.isNone(decoded)) {
          return refused(provider, "unknown", "malformed");
        }

        const entry = decoded.value;

        if (entry.type === "oauth") {
          return refused(
            provider,
            "oauth",
            HIDDEN_PROVIDERS.has(provider) ? "hidden_provider" : "oauth"
          );
        }

        return judgeApiKey(provider, entry);
      }),
  });

export class CairnCredentialStore implements CredentialStore {
  readonly authPath: string;

  constructor(authPath: string) {
    this.authPath = authPath;
  }

  async entries(): Promise<ReadonlyArray<CredentialEntry>> {
    const verdicts = await this.verdicts();

    return verdicts.map((verdict) => verdict.entry);
  }

  async read(providerId: string): Promise<Credential | undefined> {
    const verdicts = await this.verdicts();

    return Option.getOrUndefined(
      Option.flatMap(
        Option.fromNullishOr(
          verdicts.find((verdict) => verdict.entry.provider === providerId)
        ),
        (verdict) => verdict.credential
      )
    );
  }

  async list(): Promise<ReadonlyArray<CredentialInfo>> {
    const verdicts = await this.verdicts();

    return verdicts
      .filter((verdict) => Option.isSome(verdict.credential))
      .map((verdict): CredentialInfo => ({
        providerId: verdict.entry.provider,
        type: "api_key",
      }));
  }

  async modify(providerId: string): Promise<Credential | undefined> {
    return await Promise.reject(new Error(this.readOnlyText(providerId)));
  }

  async delete(providerId: string): Promise<void> {
    await Promise.reject(new Error(this.readOnlyText(providerId)));
  }

  private readOnlyText(providerId: string): string {
    return `CairnCredentialStore is read-only: Cairn never writes ${this.authPath}. Add or change the ${providerId} key in pi (/login), then reload the brain's models.`;
  }

  private async verdicts(): Promise<ReadonlyArray<CredentialVerdict>> {
    if (!existsSync(this.authPath)) {
      return [];
    }

    return judgeAuthFile(await readFile(this.authPath, "utf-8"));
  }
}
