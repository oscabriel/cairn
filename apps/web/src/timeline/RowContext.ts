import { formatDuration } from "@cairn/client-logic/Time";
import type { TimelineMessage } from "@cairn/client-logic/TimelineEntries";
import type { EntryId } from "@cairn/protocol/Ids";
import { Clock, Duration, Effect, Schedule, Schema } from "effect";
import type { Option } from "effect";
import { Component, Mount } from "effect/ui";

import type { HistoryState } from "./Model.ts";
import type { SubagentShells } from "./Subagents.ts";

export interface RowContext {
  readonly threadId: string;
  readonly workspaceRoot: Option.Option<string>;
  readonly highlightedLanguages: ReadonlyArray<string>;
  readonly highlightedCode: number;
  readonly copiedRowId: Option.Option<string>;
  readonly expanded: boolean;
  readonly retryPrompt: Option.Option<TimelineMessage>;
  readonly history: HistoryState;
  readonly historyCursor: Option.Option<EntryId>;
  readonly subagents: Option.Option<SubagentShells>;
}

export const WorkingTimer = Mount.make(
  "WorkingTimer",
  { args: { startedAt: Schema.Finite } },
  (element: HTMLElement, { startedAt }) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.sync(() => {
        element.textContent = formatDuration(Math.max(0, now - startedAt));
      })
    ).pipe(
      Effect.repeat(Schedule.spaced(Duration.seconds(1))),
      Effect.as(Component.noop)
    )
);
