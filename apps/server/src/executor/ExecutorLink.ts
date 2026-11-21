// Cairn's one link to Executor (plan "Executor tools"): one long-lived pi-mcp `McpClient` over
// `StreamableHttpTransport({url, authProvider, openGetStream: false})` and one shared
// `adaptOAuthProvider`, so concurrent 401s share one refresh: Executor treats a reused rotated
// refresh token as theft. The client declares no `elicitation` capability, so Executor runs in
// model mode and every pause comes back as a result (ExecutorReply.ts).
//
// - Sessions. Executor keeps MCP sessions and pending requests in memory. A session it no longer
//   knows (404, `McpSessionExpiredError`) means it restarted: Executor refused that request before
//   doing anything, so it is the only failure resent, once, on a new session. Any other failure
//   of a sent request leaves its outcome unknown. A request's own failure retires its session
//   (the next call opens another) without failing its siblings: each sibling's own reply says
//   whether it ran.
// - Pings. While a call is in flight the link pings Executor every 15 s, so a restart that loses a
//   long call's session shows without waiting for the request timeout: the call fails as lost, and
//   it may have run.
// - Status. `connected`, `needs-sign-in` (the grant was refused; `push/ExecutorSignInPush.ts`
//   follows `statusChanges` and tells the user once per lapse), `unreachable`, or `disabled` (no
//   grant, a grant that cannot be read, or another process holds it). A grant layer that fails
//   (a bad grant file, no `flock`, an unwritable state directory) leaves the link `disabled` with
//   the error as its detail: Executor is a service the brain can lose, never a reason not to boot.
//   A call whose connection breaks on the current session moves the status to `unreachable`; a
//   request timeout or an HTTP error Executor answered itself leaves it.
// - Sign-in. `signIn` starts an OAuth authorization from Cairn's own callback
//   (`/oauth/executor/callback`) when the grant no longer works, and `callback` finishes it. Both
//   run their OAuth flow holding the lock sessions open under, and a 401 elsewhere during one asks
//   for sign-in rather than starting a flow, so the consent page's client, verifier and state stay
//   the stored ones. Each flow gives up after `signInTimeout` (aborting its requests), so a stalled
//   Executor never holds that lock for longer. A second `signIn` while one runs gets the same
//   consent page.
//
// Only `main.ts` composes `ExecutorLink.layer`; dev and judge brains compose `FakeExecutorLink`
// (`FakeExecutor.ts`), a fake Executor on a loopback port with a grant in memory, and tests that
// need no Executor compose `layerDisabled` (Composition.test.ts greps for both rules).
//
// Ported from cairn-v1, apps/server/src/Executor.ts at 1a5cd4a (`makeConnection`, `call`, `lose`,
// `ping`, `check`, `connect`, `callback`, `CairnOAuthProvider`). Changed: one grant from the
// database (no `mcp.json` declaration, `redeclare` or `confirm`), Effect state instead of closures,
// and the scoped resource metadata URL derived from the grant's own server URL.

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

/** The path of the OAuth redirect Executor sends a sign-in back to. */
export const CALLBACK_PATH = "/oauth/executor/callback";

/** Per MCP request. An approved call runs inside `resume`, and Executor allows a program 5 minutes. */
const REQUEST_TIMEOUT_MS = 6 * 60_000;

/**
 * How long opening a session may take. The open holds the one-session lock every call waits on,
 * so a connect that hangs must give up long before a call would (T20).
 */
export const CONNECT_TIMEOUT = Duration.seconds(20);

/**
 * How long a sign-in's OAuth flow (the consent page's, or the callback's code exchange) may take.
 * It holds the lock every session open waits on, and pi-mcp's flow requests have no limit of
 * their own.
 */
export const SIGN_IN_TIMEOUT = Duration.seconds(30);

/**
 * How often the link checks again while Executor cannot be reached. A reboot starts the brain
 * before Executor's container answers, and nothing else checks until a call is made.
 */
export const RECHECK_INTERVAL = Duration.seconds(30);

/** A ping's own limit. */
const PING_TIMEOUT_MS = 5000;

/** Executor's MCP tools Cairn calls. `resume` is never offered to a model. */
export type ExecutorTool =
  | "skills"
  | "search"
  | "describe"
  | "call"
  | "execute"
  | "resume";

/** How the link behaves: how often it pings while calls are in flight. */
export const ExecutorLinkOptions = Context.Reference<{
  readonly pingInterval: Duration.Duration;
  /** How long opening a session may take. */
  readonly connectTimeout: Duration.Duration;
  /** How long a sign-in's OAuth flow may hold the session lock. */
  readonly signInTimeout: Duration.Duration;
  /** How often to check again while Executor cannot be reached. */
  readonly recheckInterval: Duration.Duration;
}>("cairn/server/executor/ExecutorLink/ExecutorLinkOptions", {
  defaultValue: () => ({
    pingInterval: Duration.seconds(15),
    connectTimeout: CONNECT_TIMEOUT,
    signInTimeout: SIGN_IN_TIMEOUT,
    recheckInterval: RECHECK_INTERVAL,
  }),
});

/** One Executor call failed. `sent` is true when Executor may have received it (it may have run). */
export class ExecutorCallError extends Schema.TaggedError<ExecutorCallError>()(
  "ExecutorCallError",
  {
    message: Schema.String,
    tool: Schema.String,
    reason: Schema.Literals([
      /** The grant was refused or there is none: nothing was sent. */
      "sign_in_required",
      /** Executor could not be reached to open a session: nothing was sent. */
      "unreachable",
      /** Executor lost the session (it restarted). */
      "session_lost",
      /** Executor answered the request with a protocol error: it did not run. */
      "rejected",
      /** The request failed after it was sent. */
      "transport",
    ]),
    sent: Schema.Boolean,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

/** A sign-in could not start or finish. */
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

/** The query Executor's redirect carries back to the callback. */
export interface CallbackQuery {
  readonly state: Option.Option<string>;
  readonly code: Option.Option<string>;
  readonly iss: Option.Option<string>;
  readonly error: Option.Option<string>;
  readonly errorDescription: Option.Option<string>;
}

/** pi-mcp's provider, holding back the PKCE verifier and redirect outside a sign-in Cairn started. */
class CairnOAuthProvider extends McpOAuthProvider {
  signingIn = false;
  redirect: Option.Option<URL> = Option.none();

  // A refresh that fails mid-call runs the redirect half of the flow; saving its verifier would
  // break a sign-in the user is in the middle of.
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

/** One MCP session. `lost` completes when Executor turned out to have forgotten it. */
interface Session {
  readonly client: McpClient;
  readonly lost: Deferred.Deferred<boolean>;
}

/** What a failed MCP request threw, kept whole for classification. */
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

/**
 * Whether `cause` says Executor refused Cairn's grant: the OAuth flow wants a new authorization,
 * or Executor still answered 401 after the one refresh the transport makes. The second is how a
 * grant whose approving browser session expired looks: Executor ties each token to that session,
 * so a refresh still issues tokens and `/mcp` refuses every one (ops/executor/NOTES.md).
 */
const grantRefused = (cause: unknown) =>
  cause instanceof McpOAuthAuthorizationRequiredError ||
  cause instanceof McpAuthRequiredError;

/**
 * Whether `cause` says Executor itself could not be reached: the connection failed or closed, or
 * a proxy in front of it answered that it is down. A request timeout or an HTTP error Executor
 * answered itself (a 500) comes from an Executor that is up.
 */
const connectionLost = (cause: unknown) =>
  cause instanceof McpHttpError
    ? cause.status === 502 || cause.status === 503 || cause.status === 504
    : !(cause instanceof McpTimeoutError);

/** A call refused before anything was sent: there is no usable grant. */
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

/**
 * Bounds a sign-in's OAuth flow, which holds the session lock: past `limit` it is interrupted,
 * which aborts its requests through the signal `tryPromise` hands it.
 */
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

/** Closes a client, ignoring a failure: the session is being dropped either way. */
const closeQuietly = (client: McpClient) =>
  Effect.tryPromise(async () => {
    await client.close();
  }).pipe(Effect.ignore);

/** What a link without a usable grant answers: every call and sign-in refused, nothing sent. */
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

/** A link that refuses everything with `detail`: no grant, or none this brain may use. */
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

/** Why a link with no usable grant is `disabled`. */
const disabledDetail = (held: boolean, unreadable: boolean) => {
  if (!held) {
    return "Another process holds Cairn's Executor grant, so this brain does not use Executor.";
  }

  return unreadable
    ? "Cairn's stored Executor grant could not be read. Delete the executor_grant row in cairn.sqlite, run `ops/wizards/phase-0.sh 9` to make a new grant, then restart the brain."
    : "Cairn has no Executor grant. Run `ops/wizards/phase-0.sh 9` to make one, then restart the brain.";
};

/** pi-mcp's redirect hook: the consent page URL is kept by `CairnOAuthProvider` instead. */
const ignoreRedirect = async () => {
  await Promise.resolve();
};

/** The scoped resource metadata URL: Executor names the scoped resource only when it carries the query. */
const resourceMetadataUrlOf = (serverUrl: string) => {
  const parsed = new URL(serverUrl);

  return new URL(
    `${parsed.origin}/.well-known/oauth-protected-resource${parsed.pathname}${parsed.search}`
  );
};

/** The brain's link to Executor. */
export class ExecutorLink extends Context.Service<
  ExecutorLink,
  {
    /**
     * One Executor tool call. A session Executor no longer knows is reopened and the request resent
     * once. Interrupting the effect aborts the request. Fails with `ExecutorCallError`.
     */
    call(
      tool: ExecutorTool,
      args: JsonObject
    ): Effect.Effect<ExecutorReply, ExecutorCallError>;
    /** Where the link stands now. */
    readonly status: Effect.Effect<ExecutorStatus>;
    /** The status, then every change. */
    readonly statusChanges: Stream.Stream<ExecutorStatus>;
    /** Starts a sign-in; returns Executor's consent page. Refused while the grant still works. */
    readonly signIn: Effect.Effect<string, ExecutorSignInError>;
    /** Finishes a sign-in from the redirect's query. */
    callback(query: CallbackQuery): Effect.Effect<void, ExecutorSignInError>;
  }
>()("cairn/server/executor/ExecutorLink") {
  /** The link over the grant `ExecutorGrant` holds. Needs `ExecutorGrant` and `ServerConfig`. */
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

      // The newest state pi-mcp saved, whether or not the store took it.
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

      // The store pi-mcp reads and writes; the grant's address is normalised as pi-mcp's own is.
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
        // Never rejects (T20): pi-mcp's provider breaks for the process's lifetime on one
        // rejected save, and then spends the rotated refresh token. The newest state is kept in
        // memory first, so the next load sees it whatever the store does, and written behind,
        // one write at a time, each writing the newest state, with retries.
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

      // One adapter for every session: concurrent 401s share one refresh. While a sign-in runs
      // its flow, a 401 elsewhere asks for sign-in instead of starting a flow of its own, which
      // could register another client or save another verifier under the consent page's feet.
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

      /** Stops handing `session` to new calls, if it is still current; true when it was. */
      const forget = Effect.fnUntraced(function* (session: Session) {
        const now = yield* Ref.get(current);

        if (Option.isSome(now) && now.value === session) {
          yield* Ref.set(current, Option.none());

          return true;
        }

        return false;
      });

      /**
       * Executor lost `session` with requests in it (the ping saw it, or a sign-in resets it):
       * forgets it, fails every request still waiting on it as lost, and closes it.
       */
      const lose = Effect.fnUntraced(function* (session: Session) {
        yield* forget(session);
        yield* Deferred.succeed(session.lost, true);
        yield* closeClient(session.client);
      });

      /**
       * One request on `session` failed: new calls get a new session, and the client is closed
       * once its siblings had their request timeout to finish. Their own replies classify them,
       * so a refused sibling is resent rather than reported as possibly run. True when `session`
       * was current.
       */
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
            // Model mode puts every pause in a result: no server-to-client stream.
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
          // The session's grant is refused: drop it, so the next call or a sign-in starts clean.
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

        // The transport broke after the request left: drop the session, the next call opens one.
        // When the connection itself was lost, Executor stopped answering, so the status leaves
        // connected until an open reaches it again.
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

      // While calls are in flight, a ping notices a restart that lost their session.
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
        // Unreachable: it may be restarting. The next ping that reaches it shows the loss.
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

      // While Executor cannot be reached, opens a session now and then, so the status recovers
      // without waiting for a call. Only `unreachable` retries: a refused grant waits for sign-in.
      const recheck = Effect.gen(function* () {
        const { state } = yield* SubscriptionRef.get(status);

        if (state === "unreachable") {
          yield* open.pipe(Effect.ignore);
        }
      });

      // Proves the grant at boot without holding boot up, then keeps checking while Executor is
      // down: a reboot starts the brain before Executor's container answers.
      yield* open.pipe(
        Effect.ignore,
        Effect.andThen(
          recheck.pipe(Effect.repeat(Schedule.spaced(options.recheckInterval)))
        ),
        Effect.forkScoped
      );

      /** Drops the sign-in-only fields (`oauthState`, the verifier) from the stored grant. */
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

      // The consent page of a new sign-in; the caller holds `opening`.
      const consentPage = Effect.gen(function* () {
        yield* reset;

        const registeredFor = yield* grant.clientRedirect.pipe(
          Effect.mapError(signInFailure("failed"))
        );

        const newClient =
          Option.isNone(registeredFor) || registeredFor.value !== redirectUrl;

        const authorizeUrl = yield* Effect.tryPromise({
          try: async (signal) => {
            // A fresh `state` and verifier for each sign-in; a client registered for another
            // redirect (`grant.ts`'s local one) is replaced.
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
        // The grant still works: nothing to sign in to, and closing a live session would cut
        // calls in flight.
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

        // The rest holds `opening`, so no session opens (and no 401 runs a flow of its own) between
        // invalidating the client and verifier and recording the consent page's state.
        return yield* opening.withPermits(1)(consentPage);
      });

      // The sign-in in flight: a second one joins it and gets its consent page, rather than
      // replacing the state and verifier the first page was built from.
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
            // In the layer's scope, so a caller that stops waiting never cancels a sign-in others
            // joined. The flight ends before its answer is out, so a sign-in started after the
            // answer is a new one.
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

        // Under `opening`, as a sign-in's start is: no other flow runs while the code is exchanged.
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

        // The grant is saved; a probe that fails for another reason leaves it, with the error
        // in the status. Only a refused grant means signing in again.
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

  /**
   * A link with no grant: status `disabled`, every call refused before anything is sent. For tests
   * and brains that compose the production extension set but are not about Executor.
   */
  static readonly layerDisabled = Layer.effect(
    ExecutorLink,
    Effect.map(disabledLink("This brain has no Executor link."), (parts) =>
      ExecutorLink.of(parts)
    )
  );

  /**
   * The deployed link: the grant in `cairn.sqlite`, imported once and held under the lock. Only
   * `main.ts` composes it. Needs `SqlClient`, `ServerConfig` and the Node platform services.
   */
  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(ExecutorGrant.layer),
    // A grant that cannot be opened leaves Executor off, never the brain down.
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
