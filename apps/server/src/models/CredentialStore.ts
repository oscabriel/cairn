import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

import type {
  ApiKeyCredential,
  Credential,
  CredentialInfo,
  CredentialStore,
  OAuthCredential,
} from "@earendil-works/pi-ai";
import { Option, Schema } from "effect";

import { ANTHROPIC_PROVIDER, isOAuthToken } from "./AnthropicGuard.ts";

export const CODEX_PROVIDER = "openai-codex";

export const OAUTH_PROVIDERS: ReadonlySet<string> = new Set([CODEX_PROVIDER]);

export interface OAuthCredentialSource {
  readonly providers: ReadonlySet<string>;
  readonly held: boolean;
  readonly lockFailure: Option.Option<string>;
  read(providerId: string): Promise<OAuthCredential | undefined>;
  modify(
    providerId: string,
    update: (current: Credential | undefined) => Promise<Credential | undefined>
  ): Promise<Credential | undefined>;
  delete(providerId: string): Promise<void>;
}

export const HIDDEN_PROVIDERS: ReadonlySet<string> = new Set([
  ANTHROPIC_PROVIDER,
  CODEX_PROVIDER,
]);

export type CredentialRefusal =
  | "hidden_provider"
  | "signed_out"
  | "not_holder"
  | "oauth_unavailable"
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

  readonly oauth: Option.Option<OAuthCredentialSource>;

  constructor(
    authPath: string,
    oauth: Option.Option<OAuthCredentialSource> = Option.none()
  ) {
    this.authPath = authPath;
    this.oauth = oauth;
  }

  async entries(): Promise<ReadonlyArray<CredentialEntry>> {
    const verdicts = await this.verdicts();

    const fromFile = verdicts
      .map((verdict) => verdict.entry)
      .filter((entry) => !OAUTH_PROVIDERS.has(entry.provider));

    const own = await Promise.all(
      [...OAUTH_PROVIDERS].map(async (provider): Promise<CredentialEntry> => ({
        provider,
        type: "oauth",
        refusal: await this.oauthRefusal(provider),
      }))
    );

    return [...fromFile, ...own];
  }

  async read(providerId: string): Promise<Credential | undefined> {
    if (OAUTH_PROVIDERS.has(providerId)) {
      return Option.isSome(this.oauth)
        ? await this.oauth.value.read(providerId)
        : undefined;
    }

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

    const keys = verdicts
      .filter((verdict) => Option.isSome(verdict.credential))
      .map((verdict): CredentialInfo => ({
        providerId: verdict.entry.provider,
        type: "api_key",
      }));

    const own = await Promise.all(
      [...OAUTH_PROVIDERS].map(async (provider) => ({
        provider,
        signedIn: (await this.read(provider)) !== undefined,
      }))
    );

    return [
      ...keys,
      ...own
        .filter((found) => found.signedIn)
        .map((found): CredentialInfo => ({
          providerId: found.provider,
          type: "oauth",
        })),
    ];
  }

  async modify(
    providerId: string,
    update: (current: Credential | undefined) => Promise<Credential | undefined>
  ): Promise<Credential | undefined> {
    if (OAUTH_PROVIDERS.has(providerId) && Option.isSome(this.oauth)) {
      return await this.oauth.value.modify(providerId, update);
    }

    return await Promise.reject(new Error(this.readOnlyText(providerId)));
  }

  async delete(providerId: string): Promise<void> {
    if (OAUTH_PROVIDERS.has(providerId) && Option.isSome(this.oauth)) {
      await this.oauth.value.delete(providerId);

      return;
    }

    await Promise.reject(new Error(this.readOnlyText(providerId)));
  }

  private readOnlyText(providerId: string): string {
    return OAUTH_PROVIDERS.has(providerId)
      ? `CairnCredentialStore keeps no ${providerId} sign-in on this brain; only the brain that holds Cairn's OAuth lock does. Sign in from that brain's Settings.`
      : `CairnCredentialStore is read-only: Cairn never writes ${this.authPath}. Add or change the key in pi (/login), then reload the brain's models.`;
  }

  private async oauthRefusal(
    provider: string
  ): Promise<Option.Option<CredentialRefusal>> {
    if (Option.isNone(this.oauth)) {
      return Option.some("not_holder");
    }

    if (Option.isSome(this.oauth.value.lockFailure)) {
      return Option.some("oauth_unavailable");
    }

    if (!this.oauth.value.held) {
      return Option.some("not_holder");
    }

    const credential = await this.oauth.value.read(provider);

    return credential === undefined ? Option.some("signed_out") : Option.none();
  }

  private async verdicts(): Promise<ReadonlyArray<CredentialVerdict>> {
    if (!existsSync(this.authPath)) {
      return [];
    }

    return judgeAuthFile(await readFile(this.authPath, "utf-8"));
  }
}
