import type { ThreadId } from "@cairn/protocol/Ids";
import type {
  ConfigureInput,
  RespondInput,
  SendInput,
  SendResult,
  StopInput,
  WithdrawInput,
  WithdrawResult,
} from "@cairn/protocol/Thread";
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  Stream,
} from "effect";

import type { HarnessError } from "../brain/HarnessSeam.ts";
import { HarnessSeam } from "../brain/HarnessSeam.ts";
import { EventSink } from "../shell/EventSink.ts";
import {
  emptyActivityPatch,
  ThreadActivityUpdate,
  ThreadMessageSent,
} from "../shell/ShellCommands.ts";
import type { ShellStoreError } from "../shell/ShellStoreError.ts";
import { ThreadRows } from "../shell/ThreadRows.ts";
import { LaunchStore } from "./LaunchStore.ts";
import type { LaunchStoreError } from "./LaunchStore.ts";
import { StopHooks } from "./StopHooks.ts";
import { ThreadLaunch } from "./ThreadLaunch.ts";
import { logTurnSubmitted, TurnContent } from "./TurnContent.ts";
import type { TurnContentError } from "./TurnContent.ts";

export class ThreadNotReady extends Schema.TaggedError<ThreadNotReady>()(
  "ThreadNotReady",
  {
    message: Schema.String,
    threadId: Schema.String,
  }
) {}

export class ThreadLaunchLost extends Schema.TaggedError<ThreadLaunchLost>()(
  "ThreadLaunchLost",
  {
    message: Schema.String,
    threadId: Schema.String,
  }
) {}

export const LaunchWait = Context.Reference<Duration.Duration>(
  "cairn/server/threads/Threads/LaunchWait",
  { defaultValue: () => Duration.seconds(60) }
);

export const LaunchFollowLimit = Context.Reference<Duration.Duration>(
  "cairn/server/threads/Threads/LaunchFollowLimit",
  { defaultValue: () => Duration.minutes(15) }
);

const LAUNCH_POLL = Duration.millis(100);

const notReady = (threadId: ThreadId) =>
  new ThreadNotReady({
    message: `Thread ${threadId} is still being prepared. Send again once it shows its first message.`,
    threadId,
  });

export class Threads extends Context.Service<
  Threads,
  {
    send(
      input: SendInput,
      from: string
    ): Effect.Effect<
      SendResult,
      | HarnessError
      | TurnContentError
      | ThreadNotReady
      | ThreadLaunchLost
      | LaunchStoreError
      | ShellStoreError
    >;
    stop(
      input: StopInput
    ): Effect.Effect<void, HarnessError | LaunchStoreError>;
    withdraw(input: WithdrawInput): Effect.Effect<WithdrawResult, HarnessError>;
    configure(input: ConfigureInput): Effect.Effect<void, HarnessError>;
    respond(input: RespondInput): Effect.Effect<void, HarnessError>;
  }
>()("cairn/server/threads/Threads") {
  static readonly layerNoDeps = Layer.effect(
    Threads,
    Effect.gen(function* () {
      const seam = yield* HarnessSeam;
      const turns = yield* TurnContent;
      const stopHooks = yield* StopHooks;
      const launcher = yield* ThreadLaunch;
      const launches = yield* LaunchStore;
      const threadRows = yield* ThreadRows;
      const sink = yield* EventSink;

      const untilLaunched = Effect.fnUntraced(function* (threadId: ThreadId) {
        const wait = Duration.toMillis(yield* LaunchWait);
        let polledSince = Option.none<number>();

        while (true) {
          if (Option.isNone(yield* launches.byThread(threadId))) {
            return yield* Effect.void;
          }

          if (yield* launcher.follow(threadId)) {
            polledSince = Option.none();
            continue;
          }

          if (Option.isNone(yield* threadRows.get(threadId))) {
            return yield* new ThreadLaunchLost({
              message: `Thread ${threadId} was never created: its launch stopped before the thread existed. Launch it again with the same message.`,
              threadId,
            });
          }

          const now = yield* Clock.currentTimeMillis;

          if (now - Option.getOrElse(polledSince, () => now) >= wait) {
            return yield* notReady(threadId);
          }

          polledSince = Option.orElse(polledSince, () => Option.some(now));
          yield* Effect.sleep(LAUNCH_POLL);
        }
      });

      const recordMessageSent = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const row = yield* threadRows.get(threadId);

          const touched = Option.exists(
            row,
            ({ shell }) =>
              Option.isSome(shell.settledOverride) ||
              Option.isSome(shell.snoozedUntil)
          );

          if (touched) {
            yield* sink.commitCommand(
              ThreadMessageSent.make({
                commandId: yield* sink.mintCommandId,
                threadId,
              })
            );
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("sent message not recorded in the shell").pipe(
              Effect.annotateLogs({
                event: "thread_message_sent_record_failed",
                threadId,
                cause: String(cause),
              })
            )
          )
        );

      const send = Effect.fn("Threads.send")(function* (
        input: SendInput,
        from: string
      ) {
        const limit = yield* LaunchFollowLimit;

        yield* untilLaunched(input.threadId).pipe(
          Effect.timeoutOrElse({
            duration: limit,
            orElse: () => Effect.fail(notReady(input.threadId)),
          })
        );

        const built = yield* turns.build(input.threadId, from, input.input);

        const submission = yield* seam.submit(input.threadId, {
          requestId: input.input.requestId,
          content: built.content,
          entry: built.entry,
          whenBusy: input.whenBusy,
        });

        yield* logTurnSubmitted(input.threadId, input.input, built, submission);
        yield* recordMessageSent(input.threadId);

        return { submissionId: submission.submissionId };
      });

      const stop = Effect.fn("Threads.stop")(function* (input: StopInput) {
        if (yield* launcher.cancel(input.threadId)) {
          return;
        }

        const subagents = Option.getOrElse(
          input.subagents,
          () => "keep" as const
        );

        yield* seam.stop(input.threadId, {
          clearQueue: input.clearQueue,
          subagents,
        });
      });

      const withdraw = Effect.fn("Threads.withdraw")(function* (
        input: WithdrawInput
      ) {
        return yield* seam.withdraw(input.threadId, input.submissionId);
      });

      const recordModel = Effect.fnUntraced(function* (
        threadId: ThreadId,
        input: ConfigureInput
      ) {
        if (
          Option.isNone(input.model) &&
          Option.isNone(input.thinkingLevel) &&
          Option.isNone(input.runtimeMode)
        ) {
          return;
        }

        yield* sink
          .commitCommand(
            ThreadActivityUpdate.make({
              commandId: yield* sink.mintCommandId,
              threadId,
              patch: {
                ...emptyActivityPatch,
                provider: Option.map(input.model, (model) => model.provider),
                modelId: Option.map(input.model, (model) => model.modelId),
                thinkingLevel: input.thinkingLevel,
                runtimeMode: input.runtimeMode,
              },
            })
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("thread model not recorded in the shell").pipe(
                Effect.annotateLogs({
                  event: "thread_model_record_failed",
                  threadId,
                  cause: String(cause),
                })
              )
            )
          );
      });

      const configure = Effect.fn("Threads.configure")(function* (
        input: ConfigureInput
      ) {
        yield* seam.configure(input.threadId, {
          model: input.model,
          thinkingLevel: input.thinkingLevel,
          cwd: Option.none(),
          runtimeMode: input.runtimeMode,
        });
        yield* recordModel(input.threadId, input);
      });

      const respond = Effect.fn("Threads.respond")(function* (
        input: RespondInput
      ) {
        yield* seam.respond(input.threadId, input.approvalId, {
          decision: input.decision,
          reason: input.reason,
          answers: input.answers,
          launch: input.launch,
        });
      });

      yield* seam.events.pipe(
        Stream.filterMap((event) =>
          Predicate.isTagged(event, "RunTerminal") &&
          event.status === "interrupted"
            ? Result.succeed(event)
            : Result.failVoid
        ),
        Stream.runForEach((event) =>
          stopHooks.run(event.threadId, event.at).pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.logError("stop hooks failed").pipe(
                  Effect.annotateLogs({
                    event: "stop_hooks_defect",
                    threadId: event.threadId,
                    cause: Cause.pretty(cause),
                  })
                )
            )
          )
        ),
        Effect.forkScoped({ startImmediately: true })
      );

      return Threads.of({ send, stop, withdraw, configure, respond });
    })
  );
}
