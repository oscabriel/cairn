import type { OAuthAuth, OAuthCredential } from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";

import { CODEX_PROVIDER } from "./CredentialStore.ts";
import { OAuthStore } from "./OAuthStore.ts";
import type { OAuthStoreError } from "./OAuthStore.ts";

const HeaderValue = Schema.String.check(Schema.isPattern(/^[!-~]+$/u));

export const CodexCredential = Schema.Struct({
  access: Schema.Redacted(HeaderValue),
  accountId: HeaderValue,
});

export type CodexCredential = typeof CodexCredential.Type;

const decodeCodexCredential = Schema.decodeEffect(CodexCredential);

export const parseCodexCredential = (input: {
  readonly access: string;
  readonly accountId: string;
}) =>
  decodeCodexCredential({
    access: Redacted.make(input.access),
    accountId: input.accountId,
  });

export const REFRESH_MARGIN = Duration.minutes(5);

export const REFRESH_TIMEOUT = Duration.seconds(15);

export class CodexAccessError extends Schema.TaggedError<CodexAccessError>()(
  "CodexAccessError",
  {
    message: Schema.String,
    reason: Schema.Literals(["storage", "refresh_failed", "malformed"]),
  }
) {}

export type CodexRefreshFn = (
  credential: OAuthCredential,
  signal: AbortSignal
) => Promise<OAuthCredential>;

export const CodexRefresh = Context.Reference<CodexRefreshFn>(
  "cairn/server/models/CodexAccess/CodexRefresh",
  {
    defaultValue: () => {
      const oauth: Option.Option<OAuthAuth> = Option.fromUndefinedOr(
        openaiCodexProvider().auth.oauth
      );

      return Option.match(oauth, {
        onNone: (): CodexRefreshFn => async () =>
          await Promise.reject(new Error("pi-ai has no Codex OAuth")),
        onSome:
          (flow): CodexRefreshFn =>
          async (credential, signal) =>
            await flow.refresh(credential, signal),
      });
    },
  }
);

const storage = (cause: OAuthStoreError) =>
  new CodexAccessError({
    message: `the Codex login could not be read (${cause.reason})`,
    reason: "storage",
  });

const AccountOf = Schema.Struct({ accountId: Schema.NonEmptyString });

const decodeAccountOf = Schema.decodeUnknownOption(AccountOf);

const needsRefresh = (credential: OAuthCredential, now: number) =>
  now + Duration.toMillis(REFRESH_MARGIN) >= credential.expires;

export class CodexAccess extends Context.Service<
  CodexAccess,
  {
    readonly credential: Effect.Effect<
      Option.Option<CodexCredential>,
      CodexAccessError
    >;
  }
>()("cairn/server/models/CodexAccess") {
  static readonly layerSignedOut = Layer.succeed(
    CodexAccess,
    CodexAccess.of({ credential: Effect.succeedNone })
  );

  static readonly layer = Layer.effect(
    CodexAccess,
    Effect.gen(function* () {
      const store = yield* OAuthStore;
      const refresh = yield* CodexRefresh;

      const refreshed = store
        .modify(CODEX_PROVIDER, (latest) =>
          Effect.gen(function* () {
            if (Option.isNone(latest)) {
              return Option.none<OAuthCredential>();
            }

            const now = yield* Clock.currentTimeMillis;

            if (!needsRefresh(latest.value, now)) {
              return Option.none<OAuthCredential>();
            }

            const next = yield* Effect.tryPromise({
              try: async () =>
                await refresh(
                  latest.value,
                  AbortSignal.timeout(Duration.toMillis(REFRESH_TIMEOUT))
                ),
              catch: () =>
                new CodexAccessError({
                  message:
                    "the Codex access token is stale and its refresh failed; sign in to Codex again if this persists",
                  reason: "refresh_failed",
                }),
            });

            return Option.some(next);
          })
        )
        .pipe(
          Effect.catchTag("OAuthStoreError", (cause) =>
            Effect.fail(storage(cause))
          )
        );

      const credential = Effect.gen(function* () {
        if (!store.held) {
          return Option.none<CodexCredential>();
        }

        const stored = yield* store
          .read(CODEX_PROVIDER)
          .pipe(Effect.mapError(storage));

        if (Option.isNone(stored)) {
          return Option.none<CodexCredential>();
        }

        const now = yield* Clock.currentTimeMillis;

        const current = needsRefresh(stored.value, now)
          ? yield* refreshed
          : stored;

        if (Option.isNone(current)) {
          return Option.none<CodexCredential>();
        }

        const account = decodeAccountOf(current.value);

        if (Option.isNone(account)) {
          return Option.none<CodexCredential>();
        }

        const { accountId } = account.value;
        const { access } = current.value;

        return Option.some(
          yield* parseCodexCredential({ access, accountId }).pipe(
            Effect.mapError(
              () =>
                new CodexAccessError({
                  message:
                    "the stored Codex login cannot go into a request header; sign in to Codex again",
                  reason: "malformed",
                })
            )
          )
        );
      }).pipe(Effect.withSpan("CodexAccess.credential"));

      return CodexAccess.of({ credential });
    })
  );

  static readonly layerIfHeld = Layer.unwrap(
    Effect.map(Effect.serviceOption(OAuthStore), (store) =>
      Option.match(store, {
        onNone: () => CodexAccess.layerSignedOut,
        onSome: (found) =>
          CodexAccess.layer.pipe(
            Layer.provide(Layer.succeed(OAuthStore, found))
          ),
      })
    )
  );
}
