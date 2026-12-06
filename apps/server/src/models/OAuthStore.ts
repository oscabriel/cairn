import path from "node:path";

import type { Credential, OAuthCredential } from "@earendil-works/pi-ai";
import {
  Clock,
  Context,
  Effect,
  FiberSet,
  FileSystem,
  Layer,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SqlClient } from "effect/sql";

import { ServerConfig } from "../Config.ts";
import type { OAuthCredentialSource } from "./CredentialStore.ts";
import { OAUTH_PROVIDERS } from "./CredentialStore.ts";

const LOCK_BUSY = 75;

export class OAuthStoreError extends Schema.TaggedError<OAuthStoreError>()(
  "OAuthStoreError",
  {
    message: Schema.String,
    operation: Schema.Literals(["lock", "read", "write", "remove"]),
    reason: Schema.Literals([
      "not_holder",
      "unavailable",
      "storage",
      "malformed",
    ]),
    provider: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

const StoredCredential = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("oauth"),
    refresh: Schema.String,
    access: Schema.String,
    expires: Schema.Finite,
  }),
  [Schema.Record(Schema.String, Schema.Json)]
);

const StoredCredentialJson = Schema.fromJsonString(StoredCredential);

const decodeStoredCredential = Schema.decodeEffect(StoredCredentialJson);

const encodeCredential = Schema.encodeUnknownEffect(StoredCredentialJson);

const CredentialRow = Schema.Struct({
  credential_json: Schema.String,
  signed_in_at: Schema.Finite,
  refreshed_at: Schema.NullOr(Schema.Finite),
});

const decodeCredentialRows = Schema.decodeUnknownEffect(
  Schema.Array(CredentialRow)
);

export interface OAuthSignIn {
  readonly signedInAt: number;
  readonly refreshedAt: Option.Option<number>;
}

export const defaultOAuthLock = (stateDir: string): string =>
  path.join(stateDir, "cairn", "oauth.lock");

const storageFailure =
  (operation: OAuthStoreError["operation"], provider: string, what: string) =>
  (cause: unknown): OAuthStoreError =>
    new OAuthStoreError({
      message: `OAuth store ${operation} failed for ${provider}: ${what}. Nothing stored changed; check cairn.sqlite, then retry.`,
      operation,
      reason: "storage",
      provider,
      cause,
    });

type LockState = "held" | "busy" | OAuthStoreError;

const refusal = (
  lock: LockState,
  operation: OAuthStoreError["operation"],
  provider: string
): OAuthStoreError =>
  lock instanceof OAuthStoreError
    ? new OAuthStoreError({
        message: `OAuth store ${operation} refused for ${provider}: the OAuth lock could not be taken when the brain started (${lock.message}), so this brain keeps no sign-ins. Fix that, then restart the brain.`,
        operation,
        reason: "unavailable",
        provider,
      })
    : new OAuthStoreError({
        message: `OAuth store ${operation} refused for ${provider}: another Cairn brain holds the OAuth lock, so this one never reads or writes sign-ins. Use the brain that holds it, or stop that brain and restart this one.`,
        operation,
        reason: "not_holder",
        provider,
      });

const holdLock = (lockFile: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;

    yield* fs.makeDirectory(path.dirname(lockFile), { recursive: true });

    const handle = yield* spawner.spawn(
      ChildProcess.make(
        "flock",
        [
          "--nonblock",
          "--conflict-exit-code",
          String(LOCK_BUSY),
          lockFile,
          "--command",
          "echo locked; exec cat",
        ],
        { stdin: "pipe", extendEnv: true }
      )
    );

    const first = yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runHead
    );

    if (Option.isSome(first) && first.value === "locked") {
      return true;
    }

    const code = yield* handle.exitCode;

    if (Number(code) !== LOCK_BUSY) {
      return yield* new OAuthStoreError({
        message: `OAuth store lock failed: flock exited ${String(code)} on ${lockFile}. Check that util-linux's flock is installed and the state directory is writable.`,
        operation: "lock",
        reason: "storage",
      });
    }

    return false;
  }).pipe(
    Effect.catchTag("PlatformError", (cause) =>
      Effect.fail(
        new OAuthStoreError({
          message: `OAuth store lock failed: flock could not run on ${lockFile}. Check that util-linux's flock is installed and the state directory is writable.`,
          operation: "lock",
          reason: "storage",
          cause,
        })
      )
    )
  );

const piUpdate = (
  provider: string,
  update: (current: Credential | undefined) => Promise<Credential | undefined>,
  current: Option.Option<OAuthCredential>
) =>
  Effect.gen(function* () {
    const next = yield* Effect.promise(
      async () => await update(Option.getOrUndefined(current))
    );

    if (next === undefined) {
      return Option.none<OAuthCredential>();
    }

    if (next.type !== "oauth") {
      return yield* new OAuthStoreError({
        message: `OAuth store write refused for ${provider}: an API key is not kept here. Nothing was stored.`,
        operation: "write",
        reason: "malformed",
        provider,
      });
    }

    return Option.some(next);
  });

const lockState = <R>(take: Effect.Effect<boolean, OAuthStoreError, R>) =>
  take.pipe(
    Effect.map((held): LockState => (held ? "held" : "busy")),
    Effect.tap((state) =>
      state === "busy"
        ? Effect.logWarning(
            "another process holds the OAuth lock; this brain will not use its sign-ins"
          ).pipe(Effect.annotateLogs({ event: "oauth_lock_busy" }))
        : Effect.void
    ),
    Effect.catchTag("OAuthStoreError", (failure) =>
      Effect.logError(
        "the OAuth lock could not be taken; this brain keeps no sign-ins"
      ).pipe(
        Effect.annotateLogs({
          event: "oauth_lock_failed",
          cause: failure.message,
        }),
        Effect.as<LockState>(failure)
      )
    )
  );

export class OAuthStore extends Context.Service<
  OAuthStore,
  {
    readonly held: boolean;
    readonly lockFailure: Option.Option<string>;
    read(
      provider: string
    ): Effect.Effect<Option.Option<OAuthCredential>, OAuthStoreError>;
    modify<E>(
      provider: string,
      update: (
        current: Option.Option<OAuthCredential>
      ) => Effect.Effect<Option.Option<OAuthCredential>, E>
    ): Effect.Effect<Option.Option<OAuthCredential>, OAuthStoreError | E>;
    signIn(
      provider: string,
      credential: OAuthCredential
    ): Effect.Effect<void, OAuthStoreError>;
    remove(provider: string): Effect.Effect<boolean, OAuthStoreError>;
    signedIn(
      provider: string
    ): Effect.Effect<Option.Option<OAuthSignIn>, OAuthStoreError>;
    readonly source: OAuthCredentialSource;
  }
>()("cairn/server/models/OAuthStore") {
  private static readonly storeOver = <R>(
    takeLock: Effect.Effect<LockState, never, R>
  ) =>
    Layer.effect(
      OAuthStore,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const clock = yield* Clock.Clock;
        const lock = yield* takeLock;
        const held = lock === "held";

        const lockFailure = Option.map(
          Option.liftPredicate(
            lock,
            (state): state is OAuthStoreError =>
              state instanceof OAuthStoreError
          ),
          (failure) => failure.message
        );

        const permit = yield* Semaphore.make(1);
        const run = yield* FiberSet.makeRuntimePromise();

        const now = () => clock.currentTimeMillisUnsafe();

        const notHolder = (
          operation: OAuthStoreError["operation"],
          provider: string
        ) => refusal(lock, operation, provider);

        const readRow = Effect.fn("OAuthStore.readRow")(function* (
          provider: string
        ) {
          const rows = yield* sql`
              SELECT credential_json, signed_in_at, refreshed_at FROM oauth_credentials
              WHERE provider_id = ${provider}
            `.pipe(
            Effect.flatMap(decodeCredentialRows),
            Effect.mapError(
              storageFailure("read", provider, "the row could not be read")
            )
          );

          return Option.fromUndefinedOr(rows[0]);
        });

        const credentialOf = Effect.fn("OAuthStore.credentialOf")(function* (
          provider: string,
          json: string
        ) {
          const stored: OAuthCredential = yield* decodeStoredCredential(
            json
          ).pipe(
            Effect.mapError(
              (cause) =>
                new OAuthStoreError({
                  message: `OAuth store read failed for ${provider}: the stored row is not an OAuth credential. Sign in again to replace it.`,
                  operation: "read",
                  reason: "malformed",
                  provider,
                  cause,
                })
            )
          );

          return stored;
        });

        const readUnlocked = Effect.fn("OAuthStore.readUnlocked")(function* (
          provider: string
        ) {
          const row = yield* readRow(provider);

          if (Option.isNone(row)) {
            return Option.none<OAuthCredential>();
          }

          return Option.some(
            yield* credentialOf(provider, row.value.credential_json)
          );
        });

        const encode = Effect.fn("OAuthStore.encode")(function* (
          provider: string,
          credential: OAuthCredential
        ) {
          return yield* encodeCredential(credential).pipe(
            Effect.mapError(
              (cause) =>
                new OAuthStoreError({
                  message: `OAuth store write refused for ${provider}: the credential is not an OAuth credential with access and refresh tokens and an expiry. Nothing was stored; sign in again.`,
                  operation: "write",
                  reason: "malformed",
                  provider,
                  cause,
                })
            )
          );
        });

        const writeSignIn = Effect.fn("OAuthStore.writeSignIn")(function* (
          provider: string,
          credential: OAuthCredential
        ) {
          const json = yield* encode(provider, credential);
          const at = now();

          yield* sql`
              INSERT INTO oauth_credentials
                (provider_id, credential_json, signed_in_at, refreshed_at, updated_at)
              VALUES (${provider}, ${json}, ${at}, NULL, ${at})
              ON CONFLICT (provider_id) DO UPDATE SET
                credential_json = excluded.credential_json,
                signed_in_at = excluded.signed_in_at,
                refreshed_at = NULL,
                updated_at = excluded.updated_at
            `.pipe(
            Effect.mapError(
              storageFailure("write", provider, "the row could not be written")
            )
          );
        });

        const writeRefresh = Effect.fn("OAuthStore.writeRefresh")(function* (
          provider: string,
          credential: OAuthCredential
        ) {
          const json = yield* encode(provider, credential);
          const at = now();

          yield* sql`
              UPDATE oauth_credentials
              SET credential_json = ${json}, refreshed_at = ${at}, updated_at = ${at}
              WHERE provider_id = ${provider}
            `.pipe(
            Effect.mapError(
              storageFailure("write", provider, "the row could not be written")
            )
          );
        });

        const read = Effect.fn("OAuthStore.read")(function* (provider: string) {
          if (!held) {
            return Option.none<OAuthCredential>();
          }

          return yield* permit.withPermits(1)(readUnlocked(provider));
        });

        const modify = <E>(
          provider: string,
          update: (
            current: Option.Option<OAuthCredential>
          ) => Effect.Effect<Option.Option<OAuthCredential>, E>
        ): Effect.Effect<Option.Option<OAuthCredential>, OAuthStoreError | E> =>
          Effect.gen(function* () {
            if (!held) {
              return yield* notHolder("write", provider);
            }

            return yield* permit.withPermits(1)(
              Effect.uninterruptible(
                Effect.gen(function* () {
                  const current = yield* readUnlocked(provider);
                  const next = yield* update(current);

                  if (Option.isNone(next)) {
                    return current;
                  }

                  yield* Option.isSome(current)
                    ? writeRefresh(provider, next.value)
                    : writeSignIn(provider, next.value);

                  return next;
                })
              )
            );
          }).pipe(Effect.withSpan("OAuthStore.modify"));

        const signIn = Effect.fn("OAuthStore.signIn")(function* (
          provider: string,
          credential: OAuthCredential
        ) {
          if (!held) {
            return yield* notHolder("write", provider);
          }

          yield* permit.withPermits(1)(
            Effect.uninterruptible(writeSignIn(provider, credential))
          );

          return yield* Effect.logInfo("signed in").pipe(
            Effect.annotateLogs({ event: "oauth_signed_in", provider })
          );
        });

        const remove = Effect.fn("OAuthStore.remove")(function* (
          provider: string
        ) {
          if (!held) {
            return yield* notHolder("remove", provider);
          }

          const removed = yield* permit.withPermits(1)(
            Effect.gen(function* () {
              const row = yield* readRow(provider);

              yield* sql`
                  DELETE FROM oauth_credentials WHERE provider_id = ${provider}
                `.pipe(
                Effect.mapError(
                  storageFailure(
                    "remove",
                    provider,
                    "the row could not be deleted"
                  )
                )
              );

              return Option.isSome(row);
            })
          );

          yield* Effect.logInfo("signed out").pipe(
            Effect.annotateLogs({ event: "oauth_signed_out", provider })
          );

          return removed;
        });

        const signedIn = Effect.fn("OAuthStore.signedIn")(function* (
          provider: string
        ) {
          if (!held) {
            return Option.none<OAuthSignIn>();
          }

          const row = yield* readRow(provider);

          return Option.map(row, (found): OAuthSignIn => ({
            signedInAt: found.signed_in_at,
            refreshedAt: Option.fromNullOr(found.refreshed_at),
          }));
        });

        const source: OAuthCredentialSource = {
          providers: OAUTH_PROVIDERS,
          held,
          lockFailure,
          read: async (provider) =>
            Option.getOrUndefined(await run(read(provider))),
          modify: async (provider, update) =>
            Option.getOrUndefined(
              await run(
                modify(provider, (current) =>
                  piUpdate(provider, update, current)
                )
              )
            ),
          delete: async (provider) => {
            await run(remove(provider));
          },
        };

        return OAuthStore.of({
          held,
          lockFailure,
          read,
          modify,
          signIn,
          remove,
          signedIn,
          source,
        });
      })
    );

  static readonly layerWith = (lockFile: string) =>
    OAuthStore.storeOver(lockState(holdLock(lockFile)));

  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;

      const ownerOnly = Effect.gen(function* () {
        yield* fs.makeDirectory(config.dataDir, { recursive: true });
        yield* fs.chmod(config.dataDir, 0o700);
      }).pipe(
        Effect.mapError(
          (cause) =>
            new OAuthStoreError({
              message:
                "OAuth store setup failed: the data directory could not be made owner-only. Check its owner and permissions",
              operation: "lock",
              reason: "storage",
              cause,
            })
        )
      );

      return OAuthStore.storeOver(
        lockState(
          Effect.andThen(ownerOnly, holdLock(defaultOAuthLock(config.stateDir)))
        )
      );
    })
  );
}
