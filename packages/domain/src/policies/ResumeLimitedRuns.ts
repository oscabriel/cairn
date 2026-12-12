import * as Domain from "@alchemy.run/domain";
import {
  Array as Arr,
  Context,
  DateTime,
  Duration,
  Effect,
  Option,
} from "effect";

import {
  endsTurn,
  LimitResumeArmed,
  LimitResumeDue,
  LimitResumeRequested,
  limitedRunOf,
  RecordLimitResume,
  ResumeAfterLimit,
  RunSettled,
  Thread,
} from "../aggregates/Thread.ts";
import type { ThreadRecord } from "../aggregates/Thread.ts";
import { BRAIN_KEY } from "../Ids.ts";
import type { RunId, ThreadId } from "../Ids.ts";
import { PiHarnessPort, RequestId } from "../Ports.ts";
import type { ModelSpec } from "../Types.ts";
import { UsagePageView } from "../views/UsagePageView.ts";
import type { UsagePage } from "../views/UsagePageView.ts";
import { policyRetry } from "./PolicyRetry.ts";

export const AutoResumeLimitedRuns = Context.Reference<boolean>(
  "cairn/domain/policies/AutoResumeLimitedRuns",
  { defaultValue: () => false }
);

export const LIMIT_RESUME_FALLBACK = Duration.hours(1);

export const LIMIT_RESUME_GRACE = Duration.minutes(1);

export const LIMIT_RESUME_HORIZON = Duration.days(7);

export const limitResumeCommandId = (threadId: ThreadId, runId: RunId) =>
  `limit-resume:${threadId}:${runId}`;

export const limitResumeRequestId = (
  threadId: ThreadId,
  runId: RunId
): RequestId => RequestId.make(limitResumeCommandId(threadId, runId));

export const providerOfModel = (
  model: Option.Option<ModelSpec>
): Option.Option<string> =>
  Option.flatMap(model, (spec) =>
    Option.fromUndefinedOr(spec.split("/").at(0))
  );

export const exhaustedWindowReset = (
  page: UsagePage,
  model: Option.Option<ModelSpec>
): Option.Option<DateTime.Utc> => {
  const provider = providerOfModel(model);
  const resets = page.providers
    .filter((usage) => Option.contains(provider, usage.provider))
    .flatMap((usage) => usage.planWindows)
    .filter((window) => window.exhausted)
    .flatMap((window) => Option.toArray(window.resetsAt));

  return Arr.last(Arr.sort(resets, DateTime.Order));
};

export interface LimitResumeClock {
  readonly reset: Option.Option<DateTime.Utc>;
  readonly failedAt: DateTime.Utc;
  readonly now: DateTime.Utc;
}

export const limitResumeAt = ({
  reset,
  failedAt,
  now,
}: LimitResumeClock): Option.Option<DateTime.Utc> =>
  Option.match(
    Option.filter(reset, (at) => DateTime.isGreaterThan(at, failedAt)),
    {
      onNone: () =>
        Option.some(
          DateTime.max(
            DateTime.addDuration(failedAt, LIMIT_RESUME_FALLBACK),
            now
          )
        ),
      onSome: (at) =>
        DateTime.isGreaterThan(
          at,
          DateTime.addDuration(now, LIMIT_RESUME_HORIZON)
        )
          ? Option.none()
          : Option.some(
              DateTime.max(DateTime.addDuration(at, LIMIT_RESUME_GRACE), now)
            ),
    }
  );

export class ArmLimitedRunResume extends Domain.Policy(
  "ArmLimitedRunResume",
  { from: Thread, on: [RunSettled, LimitResumeRequested] },
  {
    description:
      "Arm a thread whose last run failed on a usage limit to resume once the plan window resets: on its own when the brain resumes limited runs by itself, or when the user asks. The time is the latest reset of an exhausted plan window of the thread's provider, plus a minute, or an hour after the failure when no later reset is known; a reset more than seven days away arms nothing.",
  }
) {}

export class ScheduleLimitResume extends Domain.Policy(
  "ScheduleLimitResume",
  { from: Thread, on: [LimitResumeArmed] },
  {
    description:
      "Schedule the resume of an armed usage-limited run for the time it was armed for, one schedule per run, so arming again moves it; a resume that comes due after the thread was disarmed, stopped, archived or ran again records nothing.",
  }
) {}

export class ResumeLimitedRun extends Domain.Policy(
  "ResumeLimitedRun",
  { from: Thread, on: [LimitResumeDue] },
  {
    description:
      "Continue a usage-limited run whose resume came due, as the Continue of the run banner does, once per run: a subagent's resumed run then settles to its parent as any run does.",
  }
) {}

const failedAtOf = (thread: ThreadRecord, fallback: DateTime.Utc) =>
  Option.getOrElse(thread.run.endedAt, () => fallback);

export const ArmLimitedRunResumeLive = ArmLimitedRunResume.toLayer(
  Effect.gen(function* () {
    const enabled = yield* AutoResumeLimitedRuns;
    const threads = yield* Thread;
    const usage = yield* UsagePageView;

    const arm = Effect.fn("ArmLimitedRunResume.arm")(function* (
      threadId: ThreadId,
      runId: RunId,
      thread: ThreadRecord
    ) {
      const now = yield* DateTime.now;
      const page = yield* usage.get(BRAIN_KEY).pipe(Effect.orDie);
      const at = limitResumeAt({
        reset: Option.flatMap(page, (shown) =>
          exhaustedWindowReset(shown, thread.model)
        ),
        failedAt: failedAtOf(thread, now),
        now,
      });

      yield* Option.match(at, {
        onNone: () =>
          Effect.logInfo("limit resume not armed").pipe(
            Effect.annotateLogs({
              event: "thread.limit_resume_too_far",
              threadId,
              runId,
            })
          ),
        onSome: (resumeAt) =>
          threads.send(
            new RecordLimitResume({ threadId, runId, at: resumeAt })
          ),
      });
    });

    return Effect.fn("ArmLimitedRunResume.handle")(function* ({
      source,
      event,
    }) {
      if (
        event._tag === "RunSettled" &&
        (!enabled || event.outcome !== "failed" || !endsTurn(event))
      ) {
        return;
      }

      const thread = yield* threads.get(source).pipe(Effect.orDie);
      const limited = limitedRunOf(thread, source.id).pipe(
        Option.filter((runId) => runId === event.runId)
      );

      if (
        thread._tag !== "Thread" ||
        Option.isNone(limited) ||
        (event._tag === "RunSettled" && thread.stopRequested)
      ) {
        return;
      }

      yield* arm(source.id, limited.value, thread);
    });
  }),
  { retry: policyRetry }
);

export const ScheduleLimitResumeLive = ScheduleLimitResume.toLayer(
  Effect.gen(function* () {
    const threads = yield* Thread;

    return Effect.fn("ScheduleLimitResume.handle")(function* ({
      source,
      event,
    }) {
      yield* threads.schedule(
        new ResumeAfterLimit({ threadId: source.id, runId: event.runId }),
        {
          at: event.at,
          commandId: limitResumeCommandId(source.id, event.runId),
        }
      );
    });
  })
);

export const ResumeLimitedRunLive = ResumeLimitedRun.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;

    return Effect.fn("ResumeLimitedRun.handle")(function* ({ source, event }) {
      yield* harness
        .submitTurn({
          threadId: source.id,
          requestId: limitResumeRequestId(source.id, event.runId),
          kind: "follow_up",
          inputKind: "brain",
          text: Option.none(),
          attachments: [],
        })
        .pipe(
          Effect.retry({
            schedule: policyRetry,
            while: (error) => error.retryable,
          }),
          Effect.catchTag("HarnessFailed", (failure) =>
            Effect.logWarning("limit resume failed").pipe(
              Effect.annotateLogs({
                event: "thread.limit_resume_failed",
                threadId: source.id,
                runId: event.runId,
                failureClass: failure.failureClass,
              })
            )
          )
        );
    });
  })
);
