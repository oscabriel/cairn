// The goal on a thread (plan wave 6, 6H; surfaces note S1; ADR 0026): a goal is a thread with
// criteria, the project thread first among them. This module reads the goal from the thread's
// documents and draws the chat header's goal chip, which counts its criteria as the thread's
// `cairn.goal` records them ("2 of 4 met") and opens the goal panel. The panel itself is
// `GoalPanel.ts`, its own chunk: a cold load never draws it (`page/Chunks.ts`).

import type { GoalProgress } from "@cairn/client-logic/GoalProgress";
import {
  goalOf,
  goalProgress,
  goalTallyOf,
  goalTallyState,
  goalTallyText,
  isGoal,
} from "@cairn/client-logic/GoalProgress";
import { approvalRecordsOf } from "@cairn/client-logic/PendingRequests";
import type { ThreadId } from "@cairn/protocol/Ids";
import { APPROVALS_DOCUMENT, GOAL_DOCUMENT } from "@cairn/protocol/Policy";
import type { CriterionState, GoalDocument } from "@cairn/protocol/Policy";
import type { GoalTally, ShellSnapshot } from "@cairn/protocol/Shell";
import { Option, Predicate } from "effect";
import type { Schema } from "effect";
import type { Html } from "effect/ui/html";

import type { AppRoute } from "../Route.ts";
import { buttonClass } from "../ui/Button.ts";
import { classNames } from "../ui/ClassNames.ts";
import type { StatusMark } from "../ui/Glyph.ts";
import { glyph, statusGlyph } from "../ui/Glyph.ts";
import { Target } from "../ui/Phosphor.ts";
import type { Tone } from "../ui/Tone.ts";
import { TONE_TEXT } from "../ui/Tone.ts";
import { Message } from "./Message.ts";
import type { GoalPanelState } from "./Model.ts";

type H = Html.H<Message>;

/** The panel's id, which the header's chip controls. */
export const GOAL_PANEL_ID = "goal-panel";

// ---------------------------------------------------------------------------------------------
// What the chip and the panel read

/** The goal of the open thread, as its documents hold it. */
export interface GoalInputs {
  readonly threadId: ThreadId;
  readonly goal: GoalDocument;
  /** The criteria counted from the goal document: what the chip says. */
  readonly tally: GoalTally;
  readonly progress: GoalProgress;
}

/** The open thread's documents, once the thread page holds the routed thread. */
export interface ThreadDocsInput {
  readonly threadId: ThreadId;
  readonly docs: Readonly<Record<string, Schema.Json>>;
}

/** What the goal is read from: the route, the shell, and the open thread's documents. */
export interface GoalSource {
  readonly route: AppRoute;
  readonly shell: Option.Option<ShellSnapshot>;
  readonly thread: Option.Option<ThreadDocsInput>;
}

interface Memo {
  readonly shell: ShellSnapshot;
  readonly threadId: string;
  readonly goal: Schema.Json | undefined;
  readonly approvals: Schema.Json | undefined;
  readonly inputs: Option.Option<GoalInputs>;
}

// One entry: the inputs last derived, kept while the shell and the documents they read are the
// same objects, so a keystroke in the composer derives nothing and the chip keeps its drawing. Held
// outside the Model on purpose, as the work panel's memo is.
const memo = new Map<"last", Memo>();

const NO_DOCS: Readonly<Record<string, Schema.Json>> = {};

const deriveInputs = (
  shell: ShellSnapshot,
  threadId: ThreadId,
  docs: Readonly<Record<string, Schema.Json>>
): Option.Option<GoalInputs> => {
  const goal = goalOf(docs[GOAL_DOCUMENT]);

  if (!isGoal(goal)) {
    return Option.none();
  }

  return Option.map(
    Option.all({ found: goal, tally: goalTallyOf(goal) }),
    ({ found, tally }) => ({
      threadId,
      goal: found,
      tally,
      progress: goalProgress(
        threadId,
        goal,
        shell.threads,
        approvalRecordsOf(docs[APPROVALS_DOCUMENT])
      ),
    })
  );
};

/**
 * The goal the routed thread holds; none off a thread's page, or for a thread with no criteria.
 * The thread page's documents count only once they are the routed thread's.
 */
export const goalInputsOf = (source: GoalSource): Option.Option<GoalInputs> => {
  const { route } = source;

  if (!Predicate.isTagged(route, "Thread") || Option.isNone(source.shell)) {
    return Option.none();
  }

  const { threadId } = route.params;
  const shell = source.shell.value;

  const docs = Option.match(
    Option.filter(source.thread, (thread) => thread.threadId === threadId),
    { onNone: () => NO_DOCS, onSome: (thread) => thread.docs }
  );

  const goal = docs[GOAL_DOCUMENT];
  const approvals = docs[APPROVALS_DOCUMENT];
  const last = memo.get("last");

  if (
    last?.shell === shell &&
    last.threadId === threadId &&
    last.goal === goal &&
    last.approvals === approvals
  ) {
    return last.inputs;
  }

  const inputs = deriveInputs(shell, threadId, docs);

  memo.set("last", { shell, threadId, goal, approvals, inputs });

  return inputs;
};

// ---------------------------------------------------------------------------------------------
// Pieces

const STATE_LOOK: Readonly<
  Record<CriterionState, { readonly tone: Tone; readonly mark: StatusMark }>
> = {
  met: { tone: "done", mark: "done" },
  failed: { tone: "failed", mark: "failed" },
  open: { tone: "neutral", mark: "todo" },
};

/** A criterion's or the goal's state as its mark, in its tone: the only colour the panel draws. */
export const stateMark = (h: H, state: CriterionState) =>
  h.span
    .class(
      classNames("inline-flex shrink-0", TONE_TEXT[STATE_LOOK[state].tone])
    )
    .children(statusGlyph(h, STATE_LOOK[state].mark, "regular"));

// ---------------------------------------------------------------------------------------------
// The header's chip and the panel

/** What the header's chip and the panel are drawn from: the routed thread's goal. */
export interface GoalViewInputs {
  readonly inputs: Option.Option<GoalInputs>;
  /** The window is `lg` or wider: the panel is a column beside the chat, not a modal sheet. */
  readonly isWide: boolean;
}

/**
 * The chat header's goal chip, on a thread with criteria: its met count as the goal document
 * records it ("2 of 4 met"; "2/4" on a phone), its mark summing the goal. It shows or hides the
 * panel.
 */
export const goalChipView = (
  h: H,
  panel: GoalPanelState,
  { inputs }: GoalViewInputs
) =>
  Option.match(inputs, {
    onNone: () => null,
    onSome: ({ tally }) =>
      h.button
        .attr("type", "button")
        .attr("data-testid", "goal-chip")
        .attr("data-slot", "button")
        .attr("data-met", String(tally.met))
        .attr("data-total", String(tally.total))
        .attr("data-state", goalTallyState(tally))
        .attr("aria-expanded", panel.isOpen ? "true" : "false")
        .attr("aria-controls", GOAL_PANEL_ID)
        .attr("aria-label", `Goal: ${goalTallyText(tally)}`)
        .on("click", Message.ClickedGoal())
        .class(classNames(buttonClass("secondary", "small"), "shrink-0"))
        .children(
          tally.met === tally.total || tally.failed > 0
            ? stateMark(h, goalTallyState(tally))
            : h.span
                .class("inline-flex shrink-0 text-ink-2")
                .children(glyph(h, Target, "target", "small")),
          h.span
            .attr("data-slot", "goal-chip-count")
            .class("tabular-nums")
            .children(
              h.span
                .class("sm:hidden")
                .children(`${String(tally.met)}/${String(tally.total)}`),
              h.span
                .class("max-sm:hidden")
                .children(
                  `${String(tally.met)} of ${String(tally.total)} met${tally.failed > 0 ? `, ${String(tally.failed)} not met` : ""}`
                )
            )
        ),
  });
