import { ThreadId } from "@cairn/protocol/Ids";
import { ConversationView, Entry } from "@cairn/protocol/Thread";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { closedDiffPanel, DiffPanelState } from "../../diff/Model.ts";
import { QueuedSend } from "../../timeline/Model.ts";
import { TimelineProps } from "../../timeline/Timeline.ts";
import { LaunchFailure } from "./LaunchFailure.ts";

export const ThreadViewModel = Schema.Struct({
  seq: Schema.Int,
  view: ConversationView,
  entriesOffset: Schema.Int,
  hasMoreHistory: Schema.Boolean,
  older: Schema.Array(Entry),
});

export type ThreadViewModel = typeof ThreadViewModel.Type;

export const ThreadStatus = UiSchema.TaggedEnum({
  Loading: {},
  Ready: {},
  Missing: {},
  Failed: { message: Schema.String },
});

export type ThreadStatus = typeof ThreadStatus.Type;

export const ThreadPageProps = Schema.Struct({
  threadId: Schema.Option(ThreadId),
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
  launching: Schema.Boolean,
  workspaceRoot: TimelineProps.fields.workspaceRoot,
  launchFailure: Schema.Option(LaunchFailure),
  subagents: TimelineProps.fields.subagents,
  queuedSends: Schema.Array(QueuedSend),
  toggleDiffSeq: Schema.Int,
});

export type ThreadPageProps = typeof ThreadPageProps.Type;

export const ThreadPageModel = Schema.Struct({
  threadId: Schema.Option(ThreadId),
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
  launching: Schema.Boolean,
  watch: Schema.Int,
  retries: Schema.Int,
  status: ThreadStatus,
  view: Schema.Option(ThreadViewModel),
  parked: Schema.Array(
    Schema.Struct({ threadId: ThreadId, state: ThreadViewModel })
  ),
  diff: DiffPanelState,
  toggleDiffSeq: Schema.Int,
});

export type ThreadPageModel = typeof ThreadPageModel.Type;

export const PARKED_VIEW_LIMIT = 5;

export const initial: ThreadPageModel = {
  threadId: Option.none(),
  epoch: 0,
  hasClient: false,
  launching: false,
  watch: 0,
  retries: 0,
  status: ThreadStatus.Loading(),
  view: Option.none(),
  parked: [],
  diff: closedDiffPanel,
  toggleDiffSeq: 0,
};
