import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt } from "@cairn/domain/Types";
import { Duration, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { StatusBadge } from "../../kit/Badge.ts";
import type { Status } from "../../kit/Badge.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import {
  FOCUS_RING,
  MEASURED,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { StopBackgroundCommand } from "../../queries/BackgroundCommandCalls.ts";
import { brainClockTicks } from "../../queries/BrainClock.ts";
import type { BrainCallFailed } from "../../queries/BrainCommands.ts";
import { TranscriptQuery } from "../../queries/TranscriptQuery.ts";
import type { TranscriptState } from "../../queries/TranscriptState.ts";
import type {
  BackgroundCommandLine,
  BackgroundCommandStatus,
} from "../../queries/TranscriptWire.ts";
import { callFailureText } from "../Describe.ts";
import { formatElapsed } from "./TimeFormat.ts";

export const BACKGROUND_CLOCK_MS = 1000;

export const BackgroundCommandsMessage = UiSchema.TaggedEnum({
  AskedStop: { commandId: NonNegativeInt },
  CancelledStop: {},
  ConfirmedStop: {},
  SucceededStop: {},
  FailedStop: { reason: Schema.String },
  Ticked: { nowMs: Schema.Finite },
});

export type BackgroundCommandsMessage = typeof BackgroundCommandsMessage.Type;

export const BackgroundCommandsProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export const BackgroundCommandsModel = Schema.Struct({
  confirming: Schema.Option(NonNegativeInt),
  error: Schema.Option(Schema.String),
  nowMs: Schema.Finite,
});

export type BackgroundCommandsModel = typeof BackgroundCommandsModel.Type;

const BackgroundCommandsDef = Html.component({
  name: "BackgroundCommandsPanel",
  props: BackgroundCommandsProps,
  model: BackgroundCommandsModel,
  message: BackgroundCommandsMessage,
  queries: {
    transcript: {
      query: TranscriptQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
      }),
    },
  },
});

export const isRunningCommand = (line: BackgroundCommandLine): boolean =>
  line.status === "running";

export const backgroundOf = (
  transcript: AsyncResult.AsyncResult<TranscriptState, unknown>
): ReadonlyArray<BackgroundCommandLine> =>
  AsyncResult.isSuccess(transcript) ? transcript.value.background : [];

export const runningFirst = (
  lines: ReadonlyArray<BackgroundCommandLine>
): {
  readonly running: ReadonlyArray<BackgroundCommandLine>;
  readonly ended: ReadonlyArray<BackgroundCommandLine>;
} => ({
  running: lines
    .filter(isRunningCommand)
    .toSorted((left, right) => right.startedAt - left.startedAt),
  ended: lines
    .filter((line) => !isRunningCommand(line))
    .toSorted(
      (left, right) =>
        Option.getOrElse(right.endedAt, () => 0) -
        Option.getOrElse(left.endedAt, () => 0)
    ),
});

const LINE_STATUS: Readonly<
  Record<Exclude<BackgroundCommandStatus, "exited">, Status>
> = {
  running: { tone: "working", mark: "busy", word: "Running" },
  killed: { tone: "failed", mark: "failed", word: "Killed" },
  timed_out: { tone: "failed", mark: "failed", word: "Timed out" },
  stopped: { tone: "neutral", mark: "idle", word: "Stopped" },
  cut_off: { tone: "waiting", mark: "warning", word: "Cut off" },
  not_started: { tone: "failed", mark: "failed", word: "Did not start" },
};

export const commandStatus = (line: BackgroundCommandLine): Status => {
  if (line.status !== "exited") {
    return LINE_STATUS[line.status];
  }

  return Option.getOrElse(line.exitCode, () => 0) === 0
    ? { tone: "done", mark: "done", word: "Finished" }
    : { tone: "failed", mark: "failed", word: "Failed" };
};

export const endingText = (
  line: BackgroundCommandLine
): Option.Option<string> => {
  if (line.status === "exited") {
    return Option.map(line.exitCode, (code) =>
      code === 0 ? "exit code 0" : `exit code ${String(code)}`
    );
  }

  return line.status === "killed"
    ? Option.map(line.signal, (signal) => `by ${signal}`)
    : Option.none();
};

export const elapsedText = (
  line: BackgroundCommandLine,
  nowMs: number
): Option.Option<string> => {
  if (Option.isSome(line.endedAt)) {
    return Option.some(formatElapsed(line.endedAt.value - line.startedAt));
  }

  return nowMs >= line.startedAt
    ? Option.some(formatElapsed(nowMs - line.startedAt))
    : Option.none();
};

const failureText = (failure: BrainCallFailed): string =>
  failure._tag === "BrainRequestFailed"
    ? Option.getOrElse(failure.detail, () => callFailureText(failure))
    : callFailureText(failure);

const handleConfirmed = BackgroundCommandsDef.update("ConfirmedStop", ($) =>
  Option.match($.model.confirming, {
    onNone: () => $.model,
    onSome: (commandId) =>
      $.evolve({ confirming: Option.none(), error: Option.none() }).run(
        StopBackgroundCommand.make({
          brainId: $.props.brainId,
          threadId: $.props.threadId,
          commandId,
        }).pipe(
          Command.match({
            onSuccess: () => BackgroundCommandsMessage.SucceededStop(),
            onFailure: (failure) =>
              BackgroundCommandsMessage.FailedStop({
                reason: failureText(failure),
              }),
          })
        )
      ),
  })
);

export const commandClockTicks = (brainId: BrainId, millis: number) =>
  brainClockTicks(brainId, Duration.millis(millis)).pipe(
    Stream.map((nowMs) => BackgroundCommandsMessage.Ticked({ nowMs }))
  );

const commandClock = (brainId: BrainId) =>
  Subscription.make("clock", BACKGROUND_CLOCK_MS, (millis) =>
    commandClockTicks(brainId, millis)
  );

const stopControl = (
  h: Html.H<BackgroundCommandsMessage>,
  model: BackgroundCommandsModel,
  line: BackgroundCommandLine,
  busy: boolean
) => {
  const label = `Stop ${line.command}`;

  if (!Option.contains(model.confirming, line.commandId)) {
    return Button(
      h,
      {
        ...buttonDefaults<BackgroundCommandsMessage>(),
        size: "small",
        variant: "ghost",
        isDisabled: busy,
        label: Option.some(label),
        onPress: Option.some(
          BackgroundCommandsMessage.AskedStop({ commandId: line.commandId })
        ),
      },
      ["Stop"]
    );
  }

  return h.span
    .attr("role", "group")
    .attr("aria-label", `${label}?`)
    .class("inline-flex items-center gap-(--space-1)")
    .children(
      h.span.class("text-ink-2", TYPE.small).children("Stop?"),
      Button(
        h,
        {
          ...buttonDefaults<BackgroundCommandsMessage>(),
          size: "small",
          variant: "ghost",
          onPress: Option.some(BackgroundCommandsMessage.CancelledStop()),
        },
        ["Keep going"]
      ),
      Button(
        h,
        {
          ...buttonDefaults<BackgroundCommandsMessage>(),
          size: "small",
          variant: "danger",
          onPress: Option.some(BackgroundCommandsMessage.ConfirmedStop()),
        },
        ["Stop now"]
      )
    );
};

const commandRow = (
  h: Html.H<BackgroundCommandsMessage>,
  model: BackgroundCommandsModel,
  line: BackgroundCommandLine,
  busy: boolean
) => {
  const meta = [
    ...Option.toArray(elapsedText(line, model.nowMs)),
    ...Option.toArray(endingText(line)),
  ].join(", ");

  return h.li
    .key(String(line.commandId))
    .attrs({
      "data-slot": "background-command",
      "data-command": String(line.commandId),
      "data-status": line.status,
    })
    .class("flex flex-wrap items-center gap-(--space-2)")
    .children(
      StatusBadge(h, commandStatus(line)),
      h.code
        .attr("title", line.command)
        .class(
          "min-w-0 flex-1 basis-40 truncate text-ink-1",
          TYPE.small,
          MEASURED
        )
        .children(line.command),
      meta !== "" &&
        h.span
          .attr("data-slot", "background-command-meta")
          .class("text-ink-3 tabular-nums", TYPE.small)
          .children(meta),
      isRunningCommand(line) && stopControl(h, model, line, busy)
    );
};

const endedFold = (
  h: Html.H<BackgroundCommandsMessage>,
  model: BackgroundCommandsModel,
  ended: ReadonlyArray<BackgroundCommandLine>,
  busy: boolean
) =>
  h.details
    .attr("data-slot", "background-ended")
    .class("flex flex-col gap-(--space-1)")
    .children(
      h.summary
        .class(
          "flex cursor-pointer items-center gap-(--space-1) text-ink-2",
          TYPE.small,
          FOCUS_RING
        )
        .children(
          Icon(h, "ChevronRight", "small"),
          h.span.children(`Ended (${String(ended.length)})`)
        ),
      h.ul
        .attr("aria-label", "Ended background commands")
        .class("flex flex-col gap-(--space-1) pt-(--space-1)")
        .children(ended.map((line) => commandRow(h, model, line, busy)))
    );

export const BackgroundCommandsPanelNoDeps = BackgroundCommandsDef.make({
  init: () => ({
    confirming: Option.none(),
    error: Option.none(),
    nowMs: 0,
  }),
  update: {
    AskedStop: ($, { commandId }) =>
      $.evolve({ confirming: Option.some(commandId), error: Option.none() }),
    CancelledStop: ($) => $.evolve({ confirming: Option.none() }),
    ConfirmedStop: handleConfirmed,
    SucceededStop: ($) => $.model,
    FailedStop: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    Ticked: ($, { nowMs }) => $.evolve({ nowMs }),
  },
  subscriptions: ($) =>
    backgroundOf($.queries.transcript).some(isRunningCommand)
      ? [commandClock($.props.brainId)]
      : [],
  view: (h, model) => {
    const lines = backgroundOf(h.queries.transcript);
    const busy = h.isRunning(StopBackgroundCommand);
    const { running, ended } = runningFirst(lines);

    return h.section
      .attrs({
        "aria-label": "Background commands",
        "data-slot": "background-commands",
      })
      .class("flex flex-col gap-(--space-2)")
      .children(
        h.h2
          .class("text-ink-2", TYPE.small, WEIGHT_MEDIUM)
          .children("Background commands"),
        running.length === 0
          ? h.p
              .class("text-ink-3", TYPE.small)
              .children(
                ended.length === 0 ? "No background commands." : "None running."
              )
          : h.ul
              .attr("aria-label", "Running background commands")
              .class("flex flex-col gap-(--space-1)")
              .children(
                running.map((line) => commandRow(h, model, line, busy))
              ),
        ended.length > 0 && endedFold(h, model, ended, busy),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value)
      );
  },
});
