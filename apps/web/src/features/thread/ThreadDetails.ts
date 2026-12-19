import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { handFolderOf } from "@cairn/domain/Types";
import type { ChildLine } from "@cairn/domain/views/ThreadDetailView";
import { Match, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

import { StatusBadge } from "../../kit/Badge.ts";
import {
  classNames,
  FOCUS_RING,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon, ProviderMark } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { TranscriptQuery } from "../../queries/TranscriptQuery.ts";
import type { ContextUsage } from "../../queries/TranscriptState.ts";
import {
  modeWord,
  moneyOf,
  relationWord,
  titleOr,
  tokensOf,
} from "../Describe.ts";
import { parseModelSpec } from "../models/ModelSpecDisplay.ts";
import { contextMeter, contextReadingOf } from "./ContextMeter.ts";
import type { ContextTone } from "./ContextMeter.ts";
import { OpenBeside } from "./OpenBeside.ts";
import { parentLabel, runStatus } from "./WorkPanel.ts";

export const ThreadDetailsProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  root: Schema.Option(Schema.String),
});

export type ThreadDetailsProps = typeof ThreadDetailsProps.Type;

export const ThreadDetailsMessage = UiSchema.TaggedEnum({
  ClickedThread: { threadId: ThreadId },
});

export type ThreadDetailsMessage = typeof ThreadDetailsMessage.Type;

export const ThreadDetailsEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
});

export interface ContextWindow {
  readonly usedTokens: number;
  readonly windowTokens: Option.Option<number>;
  readonly percent: Option.Option<number>;
  readonly compactAt: Option.Option<number>;
  readonly compactPercent: Option.Option<number>;
  readonly tone: ContextTone;
  readonly value: string;
}

const exactTokens = (tokens: number): string => tokens.toLocaleString("en-US");

export const contextWindowOf = (usage: ContextUsage): ContextWindow => {
  const reading = contextReadingOf(Option.some(usage));
  const windowTokens = Option.filter(
    usage.windowTokens,
    (tokens) => tokens > 0
  );

  return {
    usedTokens: usage.usedTokens,
    windowTokens,
    percent: Option.map(reading, ({ percent }) => percent),
    compactAt: Option.filter(usage.compactAt, (at) => at > 0),
    compactPercent: Option.flatMap(windowTokens, (tokens) =>
      Option.map(
        Option.filter(usage.compactAt, (at) => at > 0 && at < tokens),
        (at) => (at * 100) / tokens
      )
    ),
    tone: Option.match(reading, {
      onNone: (): ContextTone => "calm",
      onSome: ({ tone }) => tone,
    }),
    value: Option.match(windowTokens, {
      onNone: () => `${exactTokens(usage.usedTokens)} tokens`,
      onSome: (tokens) =>
        `${exactTokens(usage.usedTokens)} / ${exactTokens(tokens)} tokens`,
    }),
  };
};

export const workspaceWord = (thread: ThreadRecord): string =>
  Match.valueTags(thread.workspace, {
    ProjectCheckout: () => "Project checkout",
    GitWorktree: ({ baseRef }) => `Worktree from ${baseRef}`,
    ScratchDir: () => "Scratch folder",
    HandFolder: ({ hand }) => `On ${hand}`,
  });

export const branchOf = (thread: ThreadRecord): Option.Option<string> =>
  Match.valueTags(thread.workspace, {
    ProjectCheckout: ({ branch }) => branch,
    GitWorktree: ({ branch }) => branch,
    ScratchDir: () => Option.none(),
    HandFolder: () => Option.none(),
  });

const branchText = (thread: ThreadRecord): string =>
  Option.match(handFolderOf(thread.workspace), {
    onNone: () => Option.getOrElse(branchOf(thread), () => "No branch"),
    onSome: ({ hand }) => `Not read from ${hand}`,
  });

const folderOfThread = (
  thread: ThreadRecord,
  folder: Option.Option<string>
): Option.Option<string> =>
  Option.orElse(
    Option.map(handFolderOf(thread.workspace), (place): string => place.folder),
    () => folder
  );

const TONE_FILL: Readonly<Record<ContextTone, string>> = {
  calm: "bg-ink-3",
  warning: "bg-tone-waiting",
  critical: "bg-tone-failed",
};

const TONE_TEXT: Readonly<Record<ContextTone, string>> = {
  calm: "text-ink-1",
  warning: "text-tone-waiting",
  critical: "text-tone-failed",
};

const ThreadDetailsDef = Html.component({
  name: "ThreadDetails",
  props: ThreadDetailsProps,
  model: Schema.Struct({}),
  message: ThreadDetailsMessage,
  events: ThreadDetailsEvents,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    transcript: {
      query: TranscriptQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
      }),
    },
  },
});

const row = <C extends View.Children<ThreadDetailsMessage>>(
  h: Html.H<ThreadDetailsMessage>,
  label: string,
  value: C
) =>
  h.div
    .class("flex items-baseline justify-between gap-(--space-3)", TYPE.small)
    .children(
      h.dt.class("shrink-0 text-ink-3").children(label),
      h.dd.class("min-w-0 truncate text-end text-ink-1").children(value)
    );

const section = <C extends View.Children<ThreadDetailsMessage>>(
  h: Html.H<ThreadDetailsMessage>,
  title: string,
  children: C
) =>
  h.section
    .attrs({ "aria-label": title, "data-section": title })
    .class("flex flex-col gap-(--space-2)")
    .children(
      h.h2.class("text-ink-2", TYPE.small, WEIGHT_MEDIUM).children(title),
      children
    );

const threadButton = (
  h: Html.H<ThreadDetailsMessage>,
  threadId: ThreadId,
  label: string
) =>
  h.button
    .attr("type", "button")
    .class(
      classNames(
        "min-w-0 truncate rounded-(--radius-small) text-start text-accent-text underline-offset-2 hover:underline",
        FOCUS_RING
      )
    )
    .on("click", ThreadDetailsMessage.ClickedThread({ threadId }))
    .children(label);

const workspaceSection = (
  h: Html.H<ThreadDetailsMessage>,
  thread: ThreadRecord,
  folder: Option.Option<string>
) =>
  section(h, "Workspace", [
    h.dl.class("flex flex-col gap-1").children(
      row(h, "Workspace", [workspaceWord(thread)]),
      row(h, "Branch", [branchText(thread)]),
      Option.match(folderOfThread(thread, folder), {
        onNone: () => row(h, "Folder", ["None on this brain"]),
        onSome: (at) =>
          h.div
            .class("flex flex-col gap-0.5", TYPE.small)
            .children(
              h.dt.class("text-ink-3").children("Folder"),
              h.dd
                .attr("title", at)
                .class("break-all text-ink-1", "font-(family-name:--font-code)")
                .children(at)
            ),
      })
    ),
  ]);

const modelSection = (
  h: Html.H<ThreadDetailsMessage>,
  thread: ThreadRecord
) => {
  const parsed = Option.map(thread.model, parseModelSpec);

  return section(h, "Model", [
    h.dl.class("flex flex-col gap-1").children(
      row(h, "Model", [
        Option.match(parsed, {
          onNone: () =>
            Option.match(handFolderOf(thread.workspace), {
              onNone: () => "Brain default",
              onSome: ({ hand }) => `Codex, as set up on ${hand}`,
            }),
          onSome: (shown) =>
            h.span
              .attr("title", shown.spec)
              .class("inline-flex items-center gap-1.5")
              .children(ProviderMark(h, shown.spec, "small"), shown.shortName),
        }),
      ]),
      row(h, "Permissions", [modeWord(thread.permissions.mode)])
    ),
  ]);
};

const spendSection = (h: Html.H<ThreadDetailsMessage>, thread: ThreadRecord) =>
  section(h, "Spend", [
    h.dl
      .attr("data-slot", "details-spend")
      .class("flex flex-col gap-1")
      .children(
        row(h, "Spent", [moneyOf(thread.spent.listMicros)]),
        row(h, "Tokens", [tokensOf(thread.spent.tokens)]),
        thread.spent.unpricedTokens > 0 &&
          row(h, "Unpriced", [tokensOf(thread.spent.unpricedTokens)])
      ),
  ]);

const childRow = (
  h: Html.H<ThreadDetailsMessage>,
  parentId: ThreadId,
  child: ChildLine
) => {
  const title = titleOr(child.thread.title, child.threadId);

  return h.li
    .key(child.threadId)
    .attr("data-child", child.threadId)
    .class("flex min-w-0 items-center gap-(--space-2)")
    .children(
      StatusBadge(h, runStatus(child.threadId, child.thread)),
      threadButton(h, child.threadId, title),
      h.span.class("ms-auto shrink-0").children(
        OpenBeside(h, {
          key: `open-beside:${child.threadId}`,
          props: { threadId: parentId, child: child.threadId, title },
        })
      )
    );
};

const lineageSection = (
  h: Html.H<ThreadDetailsMessage>,
  parentId: ThreadId,
  thread: ThreadRecord,
  children: ReadonlyArray<ChildLine>
) =>
  section(h, "Lineage", [
    Option.match(thread.lineage, {
      onNone: () =>
        h.p.class("text-ink-3", TYPE.small).children("A top-level thread."),
      onSome: (lineage) =>
        h.p
          .class("flex min-w-0 flex-wrap gap-x-1 text-ink-2", TYPE.small)
          .children(
            `${relationWord(lineage.relation)} of`,
            threadButton(
              h,
              lineage.parentThreadId,
              parentLabel(lineage.relation).toLowerCase()
            )
          ),
    }),
    children.length === 0
      ? h.p.class("text-ink-3", TYPE.small).children("No subagents.")
      : h.ul
          .attr("aria-label", "Subagents")
          .class("flex flex-col gap-(--space-1)")
          .children(children.map((child) => childRow(h, parentId, child))),
  ]);

const contextBar = (h: Html.H<ThreadDetailsMessage>, shown: ContextWindow) =>
  h.div
    .class("relative h-1.5 overflow-hidden rounded-full bg-select-2")
    .children(
      h.span
        .attr("data-slot", "context-fill")
        .class("block h-full rounded-full", TONE_FILL[shown.tone])
        .style({
          width: `${String(Option.getOrElse(shown.percent, () => 0))}%`,
        }),
      Option.isSome(shown.compactPercent) &&
        h.span
          .attrs({ "data-slot": "compact-mark", "aria-hidden": "true" })
          .class("absolute inset-y-0 w-0.5 bg-ink-1")
          .style({ left: `${String(shown.compactPercent.value)}%` })
    );

const contextSection = (
  h: Html.H<ThreadDetailsMessage>,
  usage: Option.Option<ContextUsage>
) =>
  section(h, "Context window", [
    Option.match(usage, {
      onNone: () =>
        h.p
          .class("text-ink-3", TYPE.small)
          .children("Measured after the next response."),
      onSome: (known) => {
        const shown = contextWindowOf(known);

        return h.div
          .attrs({
            "data-slot": "details-context",
            "data-tone": shown.tone,
            role: "meter",
            "aria-label": "Context window used",
            "aria-valuemin": "0",
            "aria-valuemax": "100",
            "aria-valuenow": String(Option.getOrElse(shown.percent, () => 0)),
            "aria-valuetext": shown.value,
          })
          .class("flex flex-col gap-1.5")
          .children(
            h.div
              .class(
                "flex items-baseline justify-between gap-2 tabular-nums",
                TYPE.small
              )
              .children(
                h.span.class(TONE_TEXT[shown.tone]).children(
                  Option.match(shown.percent, {
                    onNone: () => "Used",
                    onSome: (percent) => `${String(percent)}% used`,
                  })
                ),
                h.span
                  .attr("data-slot", "context-tokens")
                  .class("text-ink-3")
                  .children(shown.value)
              ),
            Option.isSome(shown.windowTokens) && contextBar(h, shown),
            Option.isSome(shown.compactAt) &&
              h.p
                .attr("data-slot", "compact-at")
                .class("text-ink-3 tabular-nums", TYPE.small)
                .children(
                  `Compacts automatically at ${exactTokens(shown.compactAt.value)} tokens.`
                )
          );
      },
    }),
  ]);

export const ThreadDetailsNoDeps = ThreadDetailsDef.make({
  init: () => ({}),
  update: {
    ClickedThread: ($, { threadId }) =>
      $.emit(ThreadDetailsEvents.OpenedThread({ threadId })),
  },
  view: (h) => {
    const usage = AsyncResult.isSuccess(h.queries.transcript)
      ? h.queries.transcript.value.context
      : Option.none();

    const body = AsyncResult.match(h.queries.detail, {
      onInitial: () => [h.p.class("text-ink-3").children("Loading")],
      onFailure: () => [
        h.p
          .attr("role", "alert")
          .class("text-tone-failed")
          .children("This thread could not be read."),
      ],
      onSuccess: ({ value }) => {
        if (
          Option.isNone(value.state) ||
          value.state.value.thread._tag !== "Thread"
        ) {
          return [h.p.class("text-ink-3").children("No thread here.")];
        }

        const { thread, children } = value.state.value;

        return [
          workspaceSection(h, thread, h.props.root),
          modelSection(h, thread),
          spendSection(h, thread),
          lineageSection(h, h.props.threadId, thread, children),
        ];
      },
    });

    return h.div
      .attr("data-slot", "thread-details")
      .class(
        "flex min-h-0 flex-1 flex-col gap-(--space-4) overflow-y-auto p-(--space-4)"
      )
      .children(body, contextSection(h, usage));
  },
});

export const DETAILS_LABEL = "Thread details";

export const detailsToggle = <Msg>(
  h: Html.H<Msg>,
  context: Option.Option<ContextUsage>,
  onPress: Msg
) => {
  if (Option.isNone(contextReadingOf(context))) {
    return null;
  }

  return h.button
    .attrs({
      type: "button",
      "aria-label": DETAILS_LABEL,
      "data-slot": "details-toggle",
    })
    .class(
      classNames(
        "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-small) px-1 text-ink-3 hover:bg-select-1 hover:text-ink-1",
        FOCUS_RING
      )
    )
    .on("click", onPress)
    .children(
      contextMeter(h, context),
      h.span
        .attr("title", DETAILS_LABEL)
        .class("flex @sm/header:hidden")
        .children(Icon(h, "Info", "small"))
    );
};
