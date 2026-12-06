import type { ExecutorStatus } from "@cairn/protocol/Executor";
import {
  McpAuthRequiredError,
  McpClient,
  McpError,
  McpHttpError,
  McpSessionExpiredError,
  McpTimeoutError,
  StreamableHttpTransport,
} from "@earendil-works/pi-mcp";
import type {
  McpOAuthState,
  OAuthFlowOptions,
} from "@earendil-works/pi-mcp/oauth";
import {
  adaptOAuthProvider,
  authorizeMcp,
  McpOAuthAuthorizationRequiredError,
  McpOAuthProvider,
} from "@earendil-works/pi-mcp/oauth";
import type { Stream } from "effect";
import {
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Option,
  Predicate,
  Ref,
  Schedule,
  Schema,
  Semaphore,
  SubscriptionRef,
  Result,
} from "effect";

import { ServerConfig } from "../Config.ts";
import { ExecutorGrant } from "./ExecutorGrant.ts";
import { parseReply } from "./ExecutorReply.ts";
import type { ExecutorReply, JsonObject } from "./ExecutorReply.ts";

export const CALLBACK_PATH = "/oauth/executor/callback";

const REQUEST_TIMEOUT_MS = 6 * 60_000;

export const CONNECT_TIMEOUT = Duration.seconds(20);

export const SIGN_IN_TIMEOUT = Duration.seconds(30);

export const RECHECK_INTERVAL = Duration.seconds(30);

const PING_TIMEOUT_MS = 5000;

export type ExecutorTool =
  | "skills"
  | "search"
  | "describe"
  | "call"
  | "execute"
  | "resume";

export const ExecutorLinkOptions = Context.Reference<{
  readonly pingInterval: Duration.Duration;
  readonly connectTimeout: Duration.Duration;
  readonly signInTimeout: Duration.Duration;
  readonly recheckInterval: Duration.Duration;
}>("cairn/server/executor/ExecutorLink/ExecutorLinkOptions", {
  defaultValue: () => ({
    pingInterval: Duration.seconds(15),
    connectTimeout: CONNECT_TIMEOUT,
    signInTimeout: SIGN_IN_TIMEOUT,
    recheckInterval: RECHECK_INTERVAL,
  }),
});

export class ExecutorCallError extends Schema.TaggedError<ExecutorCallError>()(
  "ExecutorCallError",
  {
    message: Schema.String,
    tool: Schema.String,
    reason: Schema.Literals([
      "sign_in_required",
      "unreachable",
      "session_lost",
      "rejected",
      "transport",
    ]),
    sent: Schema.Boolean,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export class ExecutorSignInError extends Schema.TaggedError<ExecutorSignInError>()(
  "ExecutorSignInError",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "not_configured",
      "already_connected",
      "unknown_state",
      "refused",
      "failed",
    ]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export interface CallbackQuery {
  readonly state: Option.Option<string>;
  readonly code: Option.Option<string>;
  readonly iss: Option.Option<string>;
  readonly error: Option.Option<string>;
  readonly errorDescription: Option.Option<string>;
}

class CairnOAuthProvider extends McpOAuthProvider {
  signingIn = false;
  redirect: Option.Option<URL> = Option.none();

  override async saveCodeVerifier(verifier: string) {
    if (this.signingIn) {
      await super.saveCodeVerifier(verifier);
    }
  }

  override async redirectToAuthorization(url: URL) {
    if (this.signingIn) {
      this.redirect = Option.some(url);
    }

    await Promise.resolve();
  }
}

interface Session {
  readonly client: McpClient;
  readonly lost: Deferred.Deferred<boolean>;
}

class RawFailure extends Schema.TaggedError<RawFailure>()("RawFailure", {
  cause: Schema.Defect(),
  lost: Schema.Boolean,
}) {}

const errorText = (cause: unknown) =>
  Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)
    ? cause.message
    : String(cause);

const SIGN_IN_TEXT =
  "Executor needs sign-in: Cairn's grant was refused. Open Cairn's settings and connect Executor again, then sign out of Executor in that browser so the grant outlives its session.";

const grantRefused = (cause: unknown) =>
  cause instanceof McpOAuthAuthorizationRequiredError ||
  cause instanceof McpAuthRequiredError;

const connectionLost = (cause: unknown) =>
  cause instanceof McpHttpError
    ? cause.status === 502 || cause.status === 503 || cause.status === 504
    : !(cause instanceof McpTimeoutError);

const disabledCall = (detail: string) =>
  Effect.fail(
    new ExecutorCallError({
      message: `${detail} Nothing was sent to Executor.`,
      tool: "none",
      reason: "sign_in_required",
      sent: false,
    })
  );

const signInFailure =
  (reason: ExecutorSignInError["reason"]) => (cause: unknown) =>
    new ExecutorSignInError({
      message: `Executor sign-in failed: ${errorText(cause)}. Start it again from Cairn's settings.`,
      reason,
      cause,
    });

const withinSignInBudget =
  (limit: Duration.Duration) =>
  <A, R>(flow: Effect.Effect<A, ExecutorSignInError, R>) =>
    flow.pipe(
      Effect.timeoutOrElse({
        duration: limit,
        orElse: () =>
          Effect.fail(
            new ExecutorSignInError({
              message: `Executor sign-in failed: Executor did not answer the OAuth flow within ${Duration.format(limit)}. Check that Executor is up, then start it again from Cairn's settings.`,
              reason: "failed",
            })
          ),
      })
    );

const closeQuietly = (client: McpClient) =>
  Effect.tryPromise(async () => {
    await client.close();
  }).pipe(Effect.ignore);

const disabledParts = (detail: string) => ({
  call: () => disabledCall(detail),
  signIn: Effect.fail(
    new ExecutorSignInError({
      message: `${detail} Sign-in needs a stored grant's server address.`,
      reason: "not_configured",
    })
  ),
  callback: () =>
    Effect.fail(
      new ExecutorSignInError({ message: detail, reason: "not_configured" })
    ),
});

const disabledLink = (detail: string) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;

    const status = yield* SubscriptionRef.make<ExecutorStatus>({
      state: "disabled",
      detail: Option.some(detail.slice(0, 4096)),
      checkedAt: Option.some(now),
    });

    return {
      ...disabledParts(detail),
      status: SubscriptionRef.get(status),
      statusChanges: SubscriptionRef.changes(status),
    };
  });

const disabledDetail = (held: boolean, unreadable: boolean) => {
  if (!held) {
    return "Another process holds Cairn's Executor grant, so this brain does not use Executor.";
  }

  return unreadable
    ? "Cairn's stored Executor grant could not be read. Delete the executor_grant row in cairn.sqlite, run `ops/wizards/phase-0.sh 9` to make a new grant, then restart the brain."
    : "Cairn has no Executor grant. Run `ops/wizards/phase-0.sh 9` to make one, then restart the brain.";
};

const ignoreRedirect = async () => {
  await Promise.resolve();
};

const resourceMetadataUrlOf = (serverUrl: string) => {
  const parsed = new URL(serverUrl);

  return new URL(
    `${parsed.origin}/.well-known/oauth-protected-resource${parsed.pathname}${parsed.search}`
  );
};

export class ExecutorLink extends Context.Service<
  ExecutorLink,
  {
    call(
      tool: ExecutorTool,
      args: JsonObject
    ): Effect.Effect<ExecutorReply, ExecutorCallError>;
    readonly status: Effect.Effect<ExecutorStatus>;
    readonly statusChanges: Stream.Stream<ExecutorStatus>;
    readonly signIn: Effect.Effect<string, ExecutorSignInError>;
    callback(query: CallbackQuery): Effect.Effect<void, ExecutorSignInError>;
  }
>()("cairn/server/executor/ExecutorLink") {
  static readonly layerNoDeps = Layer.effect(
    ExecutorLink,
    Effect.gen(function* () {
      const grant = yield* ExecutorGrant;
      const config = yield* ServerConfig;
      const options = yield* ExecutorLinkOptions;
      const { connectTimeout, signInTimeout } = options;
      const run = yield* FiberSet.makeRuntimePromise();
      const layerScope = yield* Effect.scope;
      const redirectUrl = `${config.origin}${CALLBACK_PATH}`;

      const loaded = yield* grant.load.pipe(
        Effect.tapError((error) =>
          Effect.logWarning("the stored Executor grant could not be read").pipe(
            Effect.annotateLogs({
              event: "executor_grant_unreadable",
              cause: error.message,
            })
          )
        ),
        Effect.result
      );

      const status = yield* SubscriptionRef.make<ExecutorStatus>({
        state: "disabled",
        detail: Option.some("Executor has not been checked yet."),
        checkedAt: Option.none(),
      });

      const setStatus = Effect.fnUntraced(function* (
        state: ExecutorStatus["state"],
        detail: Option.Option<string>
      ) {
        const now = yield* DateTime.now;
        const before = yield* SubscriptionRef.get(status);

        yield* SubscriptionRef.set(status, {
          state,
          detail: Option.map(detail, (text) => text.slice(0, 4096)),
          checkedAt: Option.some(now),
        });

        if (state === "needs-sign-in" && before.state !== "needs-sign-in") {
          yield* Effect.logWarning("Executor needs sign-in").pipe(
            Effect.annotateLogs({ event: "executor_needs_sign_in" })
          );
        }
      });

      const initial = Result.isSuccess(loaded)
        ? loaded.success
        : Option.none<McpOAuthState>();

      if (Option.isNone(initial)) {
        const detail = disabledDetail(grant.held, Result.isFailure(loaded));

        yield* setStatus("disabled", Option.some(detail));

        return ExecutorLink.of({
          ...disabledParts(detail),
          status: SubscriptionRef.get(status),
          statusChanges: SubscriptionRef.changes(status),
        });
      }

      const serverUrl = String(new URL(initial.value.serverUrl));
      const resourceMetadataUrl = resourceMetadataUrlOf(serverUrl);

      let latest = Option.none<McpOAuthState>();
      const persisting = yield* Semaphore.make(1);

      const persistLatest = persisting
        .withPermits(1)(
          Effect.suspend(() =>
            Option.match(latest, {
              onNone: () => Effect.void,
              onSome: (state) => grant.save(state),
            })
          ).pipe(
            Effect.retry({ times: 3, schedule: Schedule.spaced("1 second") })
          )
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("executor grant save failed").pipe(
              Effect.annotateLogs({
                event: "executor_grant_save_failed",
                cause: String(cause),
              })
            )
          ),
          Effect.forkIn(layerScope),
          Effect.asVoid
        );

      const store = {
        load: async () =>
          Option.getOrUndefined(
            Option.map(
              Option.isSome(latest) ? latest : await run(grant.load),
              (state) =>
                String(new URL(state.serverUrl)) === serverUrl
                  ? { ...state, serverUrl }
                  : state
            )
          ),
        save: async (state: McpOAuthState) => {
          latest = Option.some(state);
          await run(persistLatest);
        },
      };

      const provider = new CairnOAuthProvider({
        serverUrl,
        redirectUrl,
        clientMetadata: { client_name: "Cairn", scope: "mcp offline_access" },
        store,
        onRedirect: ignoreRedirect,
      });

      const adapter = adaptOAuthProvider(provider);

      const authProvider: typeof adapter = {
        token: async () => await adapter.token(),
        onUnauthorized: async (context) => {
          if (provider.signingIn) {
            throw new McpOAuthAuthorizationRequiredError();
          }

          await adapter.onUnauthorized?.(context);
        },
      };

      const current = yield* Ref.make(Option.none<Session>());
      const opening = yield* Semaphore.make(1);
      const inFlight = yield* Ref.make(0);

      const closeClient = (client: McpClient) =>
        closeQuietly(client).pipe(Effect.forkIn(layerScope), Effect.asVoid);

      const forget = Effect.fnUntraced(function* (session: Session) {
        const now = yield* Ref.get(current);

        if (Option.isSome(now) && now.value === session) {
          yield* Ref.set(current, Option.none());

          return true;
        }

        return false;
      });

      const lose = Effect.fnUntraced(function* (session: Session) {
        yield* forget(session);
        yield* Deferred.succeed(session.lost, true);
        yield* closeClient(session.client);
      });

      const retire = Effect.fnUntraced(function* (session: Session) {
        const wasCurrent = yield* forget(session);

        yield* closeQuietly(session.client).pipe(
          Effect.delay(Duration.millis(REQUEST_TIMEOUT_MS)),
          Effect.forkIn(layerScope)
        );

        return wasCurrent;
      });

      const open = opening.withPermits(1)(
        Effect.gen(function* () {
          const existing = yield* Ref.get(current);

          if (Option.isSome(existing)) {
            return existing.value;
          }

          const client = new McpClient({
            name: "cairn",
            version: "1",
            requestTimeoutMs: REQUEST_TIMEOUT_MS,
          });

          const transport = new StreamableHttpTransport({
            url: serverUrl,
            authProvider,
            openGetStream: false,
          });

          yield* Effect.tryPromise({
            try: async () => {
              await client.connect(transport);
            },
            catch: (cause) => new RawFailure({ cause, lost: false }),
          }).pipe(
            Effect.timeoutOrElse({
              duration: connectTimeout,
              orElse: () =>
                Effect.fail(
                  new RawFailure({
                    cause: new Error(
                      `no answer to initialize within ${Duration.format(connectTimeout)}`
                    ),
                    lost: false,
                  })
                ),
            }),
            Effect.onInterrupt(() => closeClient(client)),
            Effect.catchTag("RawFailure", ({ cause }) =>
              Effect.gen(function* () {
                yield* closeClient(client);

                if (grantRefused(cause)) {
                  yield* setStatus("needs-sign-in", Option.some(SIGN_IN_TEXT));

                  return yield* new ExecutorCallError({
                    message: `${SIGN_IN_TEXT} Nothing was sent to Executor.`,
                    tool: "connect",
                    reason: "sign_in_required",
                    sent: false,
                    cause,
                  });
                }

                const detail = `Executor could not be reached: ${errorText(cause)}`;

                yield* setStatus("unreachable", Option.some(detail));

                return yield* new ExecutorCallError({
                  message: `${detail}. Nothing was sent; try again once Executor is up.`,
                  tool: "connect",
                  reason: "unreachable",
                  sent: false,
                  cause,
                });
              })
            )
          );

          const session: Session = {
            client,
            lost: yield* Deferred.make<boolean>(),
          };

          yield* Ref.set(current, Option.some(session));
          yield* setStatus("connected", Option.none());

          return session;
        })
      );

      const request = (
        session: Session,
        tool: ExecutorTool,
        args: JsonObject
      ) =>
        Effect.raceFirst(
          Effect.tryPromise({
            try: async (signal) =>
              await session.client.callTool(
                tool,
                { ...args },
                {
                  signal,
                  timeoutMs: REQUEST_TIMEOUT_MS,
                }
              ),
            catch: (cause) => new RawFailure({ cause, lost: false }),
          }),
          Deferred.await(session.lost).pipe(
            Effect.andThen(
              Effect.fail(
                new RawFailure({
                  cause: new Error("Executor lost the session"),
                  lost: true,
                })
              )
            )
          )
        );

      const classify = Effect.fnUntraced(function* (
        tool: ExecutorTool,
        session: Session,
        failure: RawFailure
      ) {
        const { cause } = failure;

        if (failure.lost) {
          return new ExecutorCallError({
            message: `Executor restarted while ${tool} was in flight and lost it, so its outcome is unknown.`,
            tool,
            reason: "session_lost",
            sent: true,
          });
        }

        if (cause instanceof McpSessionExpiredError) {
          yield* retire(session);

          return new ExecutorCallError({
            message: `Executor no longer knows Cairn's session (it restarted), and refused ${tool} before running it.`,
            tool,
            reason: "session_lost",
            sent: false,
            cause,
          });
        }

        if (grantRefused(cause)) {
          yield* retire(session);
          yield* setStatus("needs-sign-in", Option.some(SIGN_IN_TEXT));

          return new ExecutorCallError({
            message: `${SIGN_IN_TEXT} Nothing was sent to Executor.`,
            tool,
            reason: "sign_in_required",
            sent: false,
            cause,
          });
        }

        if (cause instanceof McpError) {
          return new ExecutorCallError({
            message: `Executor refused ${tool}: ${errorText(cause)}.`,
            tool,
            reason: "rejected",
            sent: false,
            cause,
          });
        }

        if ((yield* retire(session)) && connectionLost(cause)) {
          yield* setStatus(
            "unreachable",
            Option.some(`Executor stopped answering: ${errorText(cause)}`)
          );
        }

        return new ExecutorCallError({
          message: `Executor ${tool} failed after it was sent: ${errorText(cause)}.`,
          tool,
          reason: "transport",
          sent: true,
          cause,
        });
      });

      const attempt = (
        tool: ExecutorTool,
        args: JsonObject,
        resent: boolean
      ): Effect.Effect<ExecutorReply, ExecutorCallError> =>
        Effect.gen(function* () {
          const session = yield* open;

          const result = yield* request(session, tool, args).pipe(
            Effect.catchTag("RawFailure", (failure) =>
              Effect.flatMap(classify(tool, session, failure), Effect.fail)
            )
          );

          return parseReply(result);
        }).pipe(
          Effect.catchIf(
            (error) =>
              error.reason === "session_lost" && !error.sent && !resent,
            () => attempt(tool, args, true)
          )
        );

      const call = Effect.fn("ExecutorLink.call")(function* (
        tool: ExecutorTool,
        args: JsonObject
      ) {
        yield* Effect.annotateCurrentSpan({ tool });

        return yield* Effect.acquireUseRelease(
          Ref.update(inFlight, (count) => count + 1),
          () => attempt(tool, args, false),
          () => Ref.update(inFlight, (count) => count - 1)
        );
      });

      const ping = Effect.gen(function* () {
        const waiting = yield* Ref.get(inFlight);
        const session = yield* Ref.get(current);

        if (waiting === 0 || Option.isNone(session)) {
          return;
        }

        const failure = yield* Effect.tryPromise({
          try: async () => {
            await session.value.client.ping({ timeoutMs: PING_TIMEOUT_MS });
          },
          catch: (cause) => new RawFailure({ cause, lost: false }),
        }).pipe(Effect.flip, Effect.option);

        if (
          Option.isSome(failure) &&
          failure.value.cause instanceof McpSessionExpiredError
        ) {
          yield* Effect.logWarning("Executor lost Cairn's session").pipe(
            Effect.annotateLogs({ event: "executor_session_lost" })
          );
          yield* lose(session.value);
        }
      });

      yield* ping.pipe(
        Effect.repeat(Schedule.spaced(options.pingInterval)),
        Effect.forkScoped
      );

      yield* Effect.addFinalizer(() =>
        Ref.get(current).pipe(
          Effect.flatMap((session) =>
            Option.match(session, {
              onNone: () => Effect.void,
              onSome: (found) => closeQuietly(found.client),
            })
          )
        )
      );

      const recheck = Effect.gen(function* () {
        const { state } = yield* SubscriptionRef.get(status);

        if (state === "unreachable") {
          yield* open.pipe(Effect.ignore);
        }
      });

      yield* open.pipe(
        Effect.ignore,
        Effect.andThen(
          recheck.pipe(Effect.repeat(Schedule.spaced(options.recheckInterval)))
        ),
        Effect.forkScoped
      );

      const forgetSignIn = Effect.gen(function* () {
        const stored = Option.isSome(latest) ? latest : yield* grant.load;

        if (Option.isSome(stored)) {
          const {
            oauthState: _state,
            codeVerifier: _verifier,
            ...rest
          } = stored.value;

          latest = Option.some(rest);
          yield* grant.save(rest);
        }
      });

      const reset = Effect.gen(function* () {
        const session = yield* Ref.get(current);

        if (Option.isSome(session)) {
          yield* lose(session.value);
        }
      });

      const consentPage = Effect.gen(function* () {
        yield* reset;

        const registeredFor = yield* grant.clientRedirect.pipe(
          Effect.mapError(signInFailure("failed"))
        );

        const newClient =
          Option.isNone(registeredFor) || registeredFor.value !== redirectUrl;

        const authorizeUrl = yield* Effect.tryPromise({
          try: async (signal) => {
            await provider.invalidateCredentials("verifier");
            await provider.invalidateCredentials("discovery");

            if (newClient) {
              await provider.invalidateCredentials("client");
            }

            const stored = await store.load();

            if (stored !== undefined) {
              const { oauthState: _state, ...rest } = stored;

              await store.save(rest);
            }

            provider.signingIn = true;
            provider.redirect = Option.none();

            try {
              const result = await authorizeMcp(provider, {
                serverUrl,
                resourceMetadataUrl,
                skipRefresh: true,
                signal,
              });

              return result === "REDIRECT" ? provider.redirect : Option.none();
            } finally {
              provider.signingIn = false;
            }
          },
          catch: signInFailure("failed"),
        }).pipe(withinSignInBudget(signInTimeout));

        if (Option.isNone(authorizeUrl)) {
          return yield* new ExecutorSignInError({
            message:
              "Executor sign-in did not ask for consent, so the grant may work again. Check Executor's status.",
            reason: "already_connected",
          });
        }

        if (newClient) {
          yield* grant
            .setClientRedirect(redirectUrl)
            .pipe(Effect.mapError(signInFailure("failed")));
        }

        const oauthState = yield* grant.load.pipe(
          Effect.mapError(signInFailure("failed")),
          Effect.map((stored) =>
            Option.flatMap(stored, (state) =>
              Option.fromUndefinedOr(state.oauthState)
            )
          )
        );

        if (Option.isNone(oauthState)) {
          return yield* new ExecutorSignInError({
            message:
              "Executor sign-in has no OAuth state to check the callback against. Start it again.",
            reason: "failed",
          });
        }

        yield* grant
          .beginSignIn(oauthState.value)
          .pipe(Effect.mapError(signInFailure("failed")));

        yield* Effect.logInfo("Executor sign-in started").pipe(
          Effect.annotateLogs({ event: "executor_sign_in_started" })
        );

        return authorizeUrl.value.href;
      });

      const startSignIn = Effect.gen(function* () {
        const working = yield* open.pipe(Effect.result);

        if (Result.isSuccess(working)) {
          return yield* new ExecutorSignInError({
            message:
              "Executor is already connected with a working grant, so no sign-in is needed.",
            reason: "already_connected",
          });
        }

        if (working.failure.reason !== "sign_in_required") {
          return yield* new ExecutorSignInError({
            message: `Executor sign-in could not start: ${working.failure.message}`,
            reason: "failed",
          });
        }

        return yield* opening.withPermits(1)(consentPage);
      });

      const signingIn = yield* Ref.make(
        Option.none<Deferred.Deferred<string, ExecutorSignInError>>()
      );

      const signIn = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const fresh = yield* Deferred.make<string, ExecutorSignInError>();

          const [flight, mine] = yield* Ref.modify(
            signingIn,
            (
              running
            ): readonly [
              readonly [
                Deferred.Deferred<string, ExecutorSignInError>,
                boolean,
              ],
              Option.Option<Deferred.Deferred<string, ExecutorSignInError>>,
            ] =>
              Option.isSome(running)
                ? [[running.value, false], running]
                : [[fresh, true], Option.some(fresh)]
          );

          if (mine) {
            yield* Effect.forkIn(
              Effect.onExit(startSignIn, (exit) =>
                Ref.set(signingIn, Option.none()).pipe(
                  Effect.andThen(Deferred.done(fresh, exit))
                )
              ),
              layerScope
            );
          }

          return yield* restore(Deferred.await(flight));
        })
      ).pipe(Effect.withSpan("ExecutorLink.signIn"));

      const callback = Effect.fn("ExecutorLink.callback")(function* (
        query: CallbackQuery
      ) {
        const known = yield* Option.match(query.state, {
          onNone: () => Effect.succeed(false),
          onSome: (state) => grant.takeSignIn(state),
        }).pipe(Effect.mapError(signInFailure("failed")));

        if (!known) {
          return yield* new ExecutorSignInError({
            message:
              "This Executor sign-in is unknown or expired. Start it again from Cairn's settings.",
            reason: "unknown_state",
          });
        }

        if (Option.isSome(query.error) || Option.isNone(query.code)) {
          const description = Option.match(query.errorDescription, {
            onNone: () => "",
            onSome: (text) => ` (${text.slice(0, 300)})`,
          });

          return yield* new ExecutorSignInError({
            message: `Executor did not sign Cairn in: ${Option.getOrElse(query.error, () => "no code")}${description}.`,
            reason: "refused",
          });
        }

        const code = query.code.value;
        const iss = Option.getOrUndefined(query.iss);

        yield* Effect.tryPromise({
          try: async (signal) => {
            provider.signingIn = true;

            try {
              const flow: OAuthFlowOptions = {
                serverUrl,
                resourceMetadataUrl,
                authorizationCode: code,
                signal,
              };

              if (iss !== undefined) {
                flow.iss = iss;
              }

              await authorizeMcp(provider, flow);
            } finally {
              provider.signingIn = false;
            }
          },
          catch: signInFailure("failed"),
        }).pipe(
          withinSignInBudget(signInTimeout),
          opening.withPermits(1),
          Effect.tapError((error) =>
            setStatus("needs-sign-in", Option.some(error.message))
          )
        );

        yield* forgetSignIn.pipe(Effect.mapError(signInFailure("failed")));
        yield* grant.signedIn.pipe(Effect.ignore);
        yield* reset;

        const probe = yield* open.pipe(Effect.result);

        if (
          Result.isFailure(probe) &&
          probe.failure.reason === "sign_in_required"
        ) {
          return yield* new ExecutorSignInError({
            message: probe.failure.message,
            reason: "refused",
          });
        }

        return yield* Effect.logInfo("Executor signed in").pipe(
          Effect.annotateLogs({ event: "executor_signed_in" })
        );
      });

      return ExecutorLink.of({
        call,
        status: SubscriptionRef.get(status),
        statusChanges: SubscriptionRef.changes(status),
        signIn,
        callback,
      });
    })
  );

  static readonly layerDisabled = Layer.effect(
    ExecutorLink,
    Effect.map(disabledLink("This brain has no Executor link."), (parts) =>
      ExecutorLink.of(parts)
    )
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(ExecutorGrant.layer),
    Layer.catchTag("ExecutorGrantError", (grantError) =>
      Layer.effect(
        ExecutorLink,
        Effect.gen(function* () {
          yield* Effect.logWarning(
            "the Executor grant could not be opened; Executor is off"
          ).pipe(
            Effect.annotateLogs({
              event: "executor_grant_failed",
              operation: grantError.operation,
              cause: grantError.message,
            })
          );

          return ExecutorLink.of(yield* disabledLink(grantError.message));
        })
      )
    )
  );
}
