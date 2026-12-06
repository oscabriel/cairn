import { LoginProgress } from "@cairn/protocol/Models";
import type {
  AuthEvent,
  AuthInteraction,
  AuthPrompt,
  OAuthAuth,
} from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { Cause } from "effect";
import {
  Context,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Schema,
  Stream,
} from "effect";

import { CODEX_PROVIDER } from "./CredentialStore.ts";
import { ModelHealth } from "./ModelHealth.ts";
import { OAuthStore } from "./OAuthStore.ts";

const DEVICE_CODE_METHOD = "device_code";

const DEVICE_CODE_SECONDS = 15 * 60;

export class CodexLoginBusy extends Schema.TaggedError<CodexLoginBusy>()(
  "CodexLoginBusy",
  { message: Schema.String }
) {}

export class CodexLogoutError extends Schema.TaggedError<CodexLogoutError>()(
  "CodexLogoutError",
  {
    message: Schema.String,
    reason: Schema.Literals(["unavailable", "storage"]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

const FailedReason = Schema.Literals([
  "expired",
  "cancelled",
  "refused",
  "unavailable",
]);

type FailedReason = typeof FailedReason.Type;

class CodexFlowFailed extends Schema.TaggedError<CodexFlowFailed>()(
  "CodexFlowFailed",
  { reason: FailedReason }
) {}

const FAILED_TEXT: Record<FailedReason, string> = {
  expired:
    "The code expired before it was entered. Nothing was stored; start the sign-in again.",
  cancelled: "The sign-in was cancelled. Nothing was stored.",
  refused:
    "OpenAI refused the sign-in. Nothing was stored; start again, and check the ChatGPT account has Codex.",
  unavailable:
    "OpenAI's sign-in could not be reached. Nothing was stored; check the network, then start again.",
};

const Steps = LoginProgress.pipe(Schema.toTaggedUnion("_tag"));

const failed = (reason: FailedReason, message = FAILED_TEXT[reason]) =>
  Steps.cases.Failed.makeOption({ reason, message });

const endWith = (
  queue: Queue.Enqueue<LoginProgress, Cause.Done>,
  last: Option.Option<LoginProgress>
) =>
  Effect.gen(function* () {
    for (const step of Option.toArray(last)) {
      Queue.offerUnsafe(queue, step);
    }

    yield* Queue.end(queue);
  });

const unavailable = (message: string) =>
  Stream.fromIterable(
    Option.toArray(failed("unavailable", message.slice(0, 4096)))
  );

const progressOf = (event: AuthEvent): Option.Option<LoginProgress> => {
  if (event.type === "device_code") {
    return Steps.cases.DeviceCode.makeOption({
      userCode: event.userCode,
      verificationUri: event.verificationUri,
      expiresInSeconds: event.expiresInSeconds ?? DEVICE_CODE_SECONDS,
    });
  }

  if (event.type === "auth_url") {
    return Steps.cases.AuthUrl.makeOption({ url: event.url });
  }

  return Steps.cases.Progress.makeOption({
    message: event.message.slice(0, 4096),
  });
};

const reasonOf = (cause: unknown): FailedReason => {
  const text =
    Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)
      ? cause.message
      : "";

  if (text.startsWith("Device flow timed out")) {
    return "expired";
  }

  if (text === "Login cancelled") {
    return "cancelled";
  }

  if (
    /failed with status|failed \(\d+\)|not enabled|Invalid|missing fields|accountId|State mismatch|device code only/u.test(
      text
    )
  ) {
    return "refused";
  }

  return "unavailable";
};

const JwtProfile = Schema.fromJsonString(
  Schema.Struct({
    "https://api.openai.com/profile": Schema.optional(
      Schema.Struct({ email: Schema.optional(Schema.String) })
    ),
  })
);

const decodeJwtProfile = Schema.decodeOption(JwtProfile);

export const accountOf = (access: string): Option.Option<string> =>
  Option.flatMap(Option.fromUndefinedOr(access.split(".")[1]), (payload) =>
    Option.flatMap(
      decodeJwtProfile(Buffer.from(payload, "base64url").toString("utf-8")),
      (claims) =>
        Option.fromUndefinedOr(
          claims["https://api.openai.com/profile"]?.email?.slice(0, 4096)
        )
    )
  );

const answerPrompt = async (prompt: AuthPrompt): Promise<string> =>
  prompt.type === "select" &&
  prompt.options.some((option) => option.id === DEVICE_CODE_METHOD)
    ? await Promise.resolve(DEVICE_CODE_METHOD)
    : await Promise.reject(
        new Error("Cairn signs in to Codex with a device code only")
      );

const resetHealth = (health: ModelHealth["Service"]) =>
  health.reset(CODEX_PROVIDER).pipe(
    Effect.catchTag("ModelHealthError", (failure) =>
      Effect.logWarning("model health not reset after a login change").pipe(
        Effect.annotateLogs({
          event: "model_health_reset_failed",
          provider: CODEX_PROVIDER,
          cause: failure.message,
        })
      )
    )
  );

export class CodexLogin extends Context.Service<
  CodexLogin,
  {
    readonly start: Stream.Stream<LoginProgress, CodexLoginBusy>;
    readonly cancel: Effect.Effect<boolean>;
    readonly logout: Effect.Effect<boolean, CodexLogoutError>;
  }
>()("cairn/server/models/CodexLogin") {
  static readonly layer = Layer.effect(
    CodexLogin,
    Effect.gen(function* () {
      const store = yield* Effect.serviceOption(OAuthStore);
      const health = yield* ModelHealth;
      const busy = yield* Ref.make(false);
      const running = yield* Ref.make(Option.none<Fiber.Fiber<void>>());

      const oauth: Option.Option<OAuthAuth> = Option.fromUndefinedOr(
        openaiCodexProvider().auth.oauth
      );

      const run = (
        holder: OAuthStore["Service"],
        flow: OAuthAuth
      ): Stream.Stream<LoginProgress, CodexLoginBusy> =>
        Stream.callback<LoginProgress, CodexLoginBusy>((queue) =>
          Effect.gen(function* () {
            const claimed = yield* Ref.modify(busy, (taken) =>
              taken ? [false, taken] : [true, true]
            );

            if (!claimed) {
              return yield* new CodexLoginBusy({
                message:
                  "A Codex sign-in is already running. Cancel it, or finish it, then start again.",
              });
            }

            yield* Effect.addFinalizer(() =>
              Effect.andThen(
                Ref.set(running, Option.none()),
                Ref.set(busy, false)
              )
            );

            const login = Effect.tryPromise({
              try: async (signal) => {
                const interaction: AuthInteraction = {
                  signal,
                  prompt: answerPrompt,
                  notify: (event) => {
                    for (const step of Option.toArray(progressOf(event))) {
                      Queue.offerUnsafe(queue, step);
                    }
                  },
                };

                return await flow.login({ ...interaction, signal });
              },
              catch: (cause) =>
                new CodexFlowFailed({ reason: reasonOf(cause) }),
            }).pipe(
              Effect.flatMap((credential) =>
                Effect.uninterruptible(
                  holder.signIn(CODEX_PROVIDER, credential).pipe(
                    Effect.andThen(resetHealth(health)),
                    Effect.as(
                      Steps.cases.SignedIn.makeOption({
                        account: accountOf(credential.access),
                      })
                    ),
                    Effect.catchTag("OAuthStoreError", (failure) =>
                      Effect.succeed(
                        failed(
                          "unavailable",
                          `The sign-in succeeded but could not be stored (${failure.reason}). Start it again.`
                        )
                      )
                    ),
                    Effect.flatMap((last) => endWith(queue, last))
                  )
                )
              ),
              Effect.catchTag("CodexFlowFailed", ({ reason }) =>
                Effect.logWarning("codex sign-in failed").pipe(
                  Effect.annotateLogs({ event: "codex_login_failed", reason }),
                  Effect.andThen(endWith(queue, failed(reason)))
                )
              ),
              Effect.onInterrupt(() => endWith(queue, failed("cancelled")))
            );

            const fiber = yield* Effect.forkScoped(login);

            return yield* Ref.set(running, Option.some(fiber));
          })
        );

      const start = Stream.unwrap(
        Effect.sync(() => {
          if (Option.isNone(store) || Option.isNone(oauth)) {
            return unavailable(
              "This brain keeps no Codex sign-in. Sign in on the deployed brain."
            );
          }

          if (Option.isSome(store.value.lockFailure)) {
            return unavailable(
              "This brain could not set up its OAuth store when it started, so it keeps no Codex sign-in. Check that flock is installed and that the state and data directories are writable and owned by you, then restart the brain."
            );
          }

          if (!store.value.held) {
            return unavailable(
              "Another Cairn brain holds the OAuth lock, so this one cannot sign in. Sign in on that brain."
            );
          }

          return run(store.value, oauth.value);
        })
      );

      const cancel = Effect.gen(function* () {
        const current = yield* Ref.get(running);

        for (const fiber of Option.toArray(current)) {
          yield* Fiber.interrupt(fiber);
        }

        return Option.isSome(current);
      }).pipe(Effect.withSpan("CodexLogin.cancel"));

      const logout = Effect.gen(function* () {
        if (Option.isNone(store)) {
          return yield* new CodexLogoutError({
            message:
              "This brain keeps no Codex sign-in. Sign out on the deployed brain.",
            reason: "unavailable",
          });
        }

        return yield* store.value.remove(CODEX_PROVIDER).pipe(
          Effect.tap(() => resetHealth(health)),
          Effect.uninterruptible,
          Effect.mapError(
            (failure) =>
              new CodexLogoutError({
                message: failure.message,
                reason:
                  failure.reason === "not_holder" ||
                  failure.reason === "unavailable"
                    ? "unavailable"
                    : "storage",
                cause: failure,
              })
          )
        );
      }).pipe(Effect.withSpan("CodexLogin.logout"));

      return CodexLogin.of({ start, cancel, logout });
    })
  );
}
