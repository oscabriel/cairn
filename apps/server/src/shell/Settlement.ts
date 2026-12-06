import { hasLiveChildren } from "@cairn/client-logic/SubagentTally";
import { effectiveSnoozed } from "@cairn/client-logic/ThreadSettled";
import type { ThreadShell } from "@cairn/protocol/Shell";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
} from "effect";

import { SettingsStore } from "../models/SettingsStore.ts";
import { EventSink } from "./EventSink.ts";
import { EventStore } from "./EventStore.ts";
import {
  isThreadBusy,
  ThreadAutoSettle,
  ThreadSnoozeExpire,
} from "./ShellCommands.ts";
import type { ShellStoreError } from "./ShellStoreError.ts";
import { isLiveThread, ThreadRows } from "./ThreadRows.ts";
import type { ThreadRow } from "./ThreadRows.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export const QUEUED_TURN_START_GRACE_MS = 2 * 60 * 1000;

const SNOOZE_CHECK_CEILING = Duration.minutes(5);

const SNOOZE_RETRY_DELAY = Duration.seconds(30);

const millis = (value: Option.Option<DateTime.Utc>) =>
  Option.map(value, DateTime.toEpochMillis);

const latestMillis = (values: ReadonlyArray<Option.Option<number>>) =>
  Option.reduceCompact(values, Number.NEGATIVE_INFINITY, Math.max);

const hasAny = (values: ReadonlyArray<Option.Option<number>>) =>
  values.some(Option.isSome);

export const threadHasQueuedTurnStart = (
  shell: ThreadShell,
  nowMs: number
): boolean => {
  if (shell.activity === "failed") {
    return false;
  }

  return Option.match(millis(shell.latestUserMessageAt), {
    onNone: () => false,
    onSome: (messageAtMs) => {
      if (Math.abs(nowMs - messageAtMs) > QUEUED_TURN_START_GRACE_MS) {
        return false;
      }

      const runTimes = [
        millis(shell.latestRunRequestedAt),
        millis(shell.latestRunStartedAt),
        millis(shell.latestRunCompletedAt),
      ];

      return (
        !hasAny(runTimes) ||
        runTimes.every((value) =>
          Option.match(value, {
            onNone: () => true,
            onSome: (at) => at < messageAtMs,
          })
        )
      );
    },
  });
};

export const isSnoozed = (shell: ThreadShell, nowMs: number): boolean =>
  effectiveSnoozed(shell, DateTime.makeUnsafe(nowMs));

export const isAutoSettlementCandidate = (
  row: ThreadRow,
  nowMs: number
): boolean => {
  const { shell } = row;

  return (
    isLiveThread(row) &&
    Option.isNone(shell.settledOverride) &&
    Option.isNone(shell.pinnedAt) &&
    Option.isNone(shell.autoSettleDisabledAt) &&
    Option.isNone(shell.pendingRuntimeRequest) &&
    !isThreadBusy(shell) &&
    shell.queueLength === 0 &&
    !threadHasQueuedTurnStart(shell, nowMs) &&
    !isSnoozed(shell, nowMs) &&
    Option.isNone(shell.lineage) &&
    !hasLiveChildren(shell.subagents)
  );
};

export const resolveAutoSettlementAt = (input: {
  readonly row: ThreadRow;
  readonly nowMs: number;
  readonly autoSettleDays: number;
}): Option.Option<DateTime.Utc> => {
  const { row, nowMs, autoSettleDays } = input;
  const { shell } = row;

  if (autoSettleDays <= 0 || !isAutoSettlementCandidate(row, nowMs)) {
    return Option.none();
  }

  const activity = [
    millis(shell.latestUserMessageAt),
    millis(shell.latestRunRequestedAt),
    millis(shell.latestRunStartedAt),
    millis(shell.latestRunCompletedAt),
  ];

  const activityAtMs = hasAny(activity)
    ? latestMillis(activity)
    : DateTime.toEpochMillis(shell.createdAt);

  const timerWake = Option.filter(
    millis(shell.snoozedUntil),
    (until) => until <= nowMs
  );

  const inactivityAtMs = latestMillis([
    Option.some(activityAtMs),
    millis(row.lastSnoozeWakeAt),
    timerWake,
  ]);

  return inactivityAtMs < nowMs - autoSettleDays * DAY_MS
    ? Option.some(DateTime.makeUnsafe(inactivityAtMs))
    : Option.none();
};

export class Settlement extends Context.Service<
  Settlement,
  {
    readonly sweep: Effect.Effect<number, ShellStoreError>;
    readonly wakeSnoozed: Effect.Effect<number, ShellStoreError>;
  }
>()("cairn/server/shell/Settlement") {
  static readonly layerNoDeps = Layer.effect(
    Settlement,
    Effect.gen(function* () {
      const sink = yield* EventSink;
      const threads = yield* ThreadRows;
      const eventStore = yield* EventStore;
      const settingsStore = yield* SettingsStore;

      const commitQuietly = (
        effect: Effect.Effect<
          boolean,
          ShellStoreError | Effect.Error<ReturnType<typeof sink.commitCommand>>
        >
      ) =>
        effect.pipe(
          Effect.catchTags({
            ShellTargetNotFound: () => Effect.succeed(false),
            ProjectWorkspaceConflictError: () => Effect.succeed(false),
            ShellCommandInvalid: () => Effect.succeed(false),
            ShellCommandConflict: () => Effect.succeed(false),
          })
        );

      const sweep = Effect.gen(function* () {
        const settings = yield* settingsStore.get.pipe(
          Effect.tapError((error) =>
            Effect.logWarning("auto-settle skipped: settings unreadable").pipe(
              Effect.annotateLogs({
                event: "settlement_settings_unreadable",
                error: error.message,
              })
            )
          ),
          Effect.option
        );

        if (Option.isNone(settings)) {
          return 0;
        }

        const { autoSettleDays } = settings.value;
        const rows = yield* threads.listLive;
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        let settled = 0;

        for (const row of rows) {
          const settledAt = resolveAutoSettlementAt({
            row,
            nowMs,
            autoSettleDays,
          });

          if (Option.isSome(settledAt)) {
            const committed = yield* commitQuietly(
              sink
                .commitCommand(
                  ThreadAutoSettle.make({
                    commandId: yield* sink.mintCommandId,
                    threadId: row.shell.id,
                    snapshotAt: row.shell.updatedAt,
                    settledAt: settledAt.value,
                  })
                )
                .pipe(Effect.as(true))
            );

            settled += committed ? 1 : 0;
          }
        }

        return settled;
      }).pipe(Effect.withSpan("Settlement.sweep"));

      const wakeSnoozed = Effect.gen(function* () {
        const now = yield* DateTime.now;
        const due = yield* threads.snoozesEndedBy(now);
        let woke = 0;

        for (const row of due) {
          if (Option.isSome(row.shell.snoozedUntil)) {
            const committed = yield* commitQuietly(
              sink
                .commitCommand(
                  ThreadSnoozeExpire.make({
                    commandId: yield* sink.mintCommandId,
                    threadId: row.shell.id,
                    snoozedUntil: row.shell.snoozedUntil.value,
                  })
                )
                .pipe(Effect.as(true))
            );

            woke += committed ? 1 : 0;
          }
        }

        return woke;
      }).pipe(Effect.withSpan("Settlement.wakeSnoozed"));

      const snoozeChanges = yield* eventStore.subscribe;

      const nextSnoozeChange = Effect.gen(function* () {
        while (true) {
          const event = yield* PubSub.take(snoozeChanges);

          if (event.type === "thread.snoozed") {
            return;
          }
        }
      });

      const snoozePass = Effect.gen(function* () {
        yield* wakeSnoozed;
        const next = yield* threads.nextSnoozeEnd;
        const now = yield* DateTime.now;

        return Option.match(next, {
          onNone: () => SNOOZE_CHECK_CEILING,
          onSome: (at) =>
            Duration.min(
              SNOOZE_CHECK_CEILING,
              Duration.millis(
                Math.max(
                  0,
                  DateTime.toEpochMillis(at) - DateTime.toEpochMillis(now)
                )
              )
            ),
        });
      }).pipe(
        Effect.catchTag("ShellStoreError", (failure) =>
          Effect.logWarning("snooze wake failed", {
            error: failure.message,
          }).pipe(Effect.as(SNOOZE_RETRY_DELAY))
        )
      );

      yield* Effect.gen(function* () {
        while (true) {
          const delay = yield* snoozePass;

          yield* nextSnoozeChange.pipe(
            Effect.timeoutOrElse({ duration: delay, orElse: () => Effect.void })
          );
        }
      }).pipe(Effect.forkScoped);

      return Settlement.of({ sweep, wakeSnoozed });
    })
  );
}
