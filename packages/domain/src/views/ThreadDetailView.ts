import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import type { ApprovalState } from "../aggregates/Approval.ts";
import { RequestedApproval } from "../aggregates/Approval.ts";
import { Thread, ThreadRecord, ThreadState } from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { ApprovalId, ThreadId } from "../Ids.ts";
import { ApprovalIndexView } from "./ApprovalIndexView.ts";
import { replaceOrAppend } from "./Lines.ts";
import { readThreadFrom } from "./ReadAccess.ts";
import { ThreadIndexView } from "./ThreadIndexView.ts";

export const RECENT_SETTLED_APPROVALS = 50;

export const ApprovalLine = Schema.Struct({
  approvalId: ApprovalId,
  approval: RequestedApproval,
});

export type ApprovalLine = typeof ApprovalLine.Type;

export const ChildLine = Schema.Struct({
  threadId: ThreadId,
  thread: ThreadRecord,
});

export type ChildLine = typeof ChildLine.Type;

export const ThreadDetail = Schema.Struct({
  thread: ThreadState,
  approvals: Schema.Array(ApprovalLine),
  children: Schema.Array(ChildLine),
  descendantRequests: Schema.Array(ApprovalLine),
});

export type ThreadDetail = typeof ThreadDetail.Type;

const requested = (
  state: ApprovalState | null
): Option.Option<RequestedApproval> =>
  state !== null && state._tag === "Requested"
    ? Option.some(state)
    : Option.none();

const threadRefOf = (threadId: Option.Option<ThreadId>) =>
  Option.getOrUndefined(Option.map(threadId, (id) => Thread.ref(id)));

const parentRef = (state: ThreadState | null) =>
  state !== null && state._tag === "Thread" && Option.isSome(state.lineage)
    ? Thread.ref(state.lineage.value.parentThreadId)
    : undefined;

const approvalParent = (approval: RequestedApproval): Option.Option<ThreadId> =>
  Option.filter(
    approval.parentThreadId,
    (parentThreadId) => parentThreadId !== approval.threadId
  );

const approvalRoot = (approval: RequestedApproval): Option.Option<ThreadId> =>
  approval.rootThreadId === approval.threadId ||
  Option.exists(
    approval.parentThreadId,
    (parentThreadId) => parentThreadId === approval.rootThreadId
  )
    ? Option.none()
    : Option.some(approval.rootThreadId);

const trimSettled = (
  lines: ReadonlyArray<ApprovalLine>
): ReadonlyArray<ApprovalLine> => {
  const settled = lines.filter((line) => line.approval.status !== "pending");
  const dropped = new Set(
    settled
      .slice(0, Math.max(0, settled.length - RECENT_SETTLED_APPROVALS))
      .map((line) => line.approvalId)
  );

  return lines.filter((line) => !dropped.has(line.approvalId));
};

const withOwnApproval = (
  view: ThreadDetail,
  approvalId: ApprovalId,
  state: ApprovalState | null
): ThreadDetail =>
  Option.match(requested(state), {
    onNone: () => view,
    onSome: (approval) => ({
      ...view,
      approvals: trimSettled(
        replaceOrAppend(
          view.approvals,
          (line) => line.approvalId === approvalId,
          { approvalId, approval }
        )
      ),
    }),
  });

const withDescendantRequest = (
  view: ThreadDetail,
  approvalId: ApprovalId,
  state: ApprovalState | null
): ThreadDetail =>
  Option.match(requested(state), {
    onNone: () => view,
    onSome: (approval) => {
      const others = view.descendantRequests.filter(
        (line) => line.approvalId !== approvalId
      );

      return {
        ...view,
        descendantRequests:
          approval.status === "pending"
            ? replaceOrAppend(
                view.descendantRequests,
                (line) => line.approvalId === approvalId,
                { approvalId, approval }
              )
            : others,
      };
    },
  });

const withChild = (
  view: ThreadDetail,
  threadId: ThreadId,
  state: ThreadState | null
): ThreadDetail => {
  if (state === null || state._tag !== "Thread") {
    return view;
  }

  return {
    ...view,
    children: state.deleted
      ? view.children.filter((line) => line.threadId !== threadId)
      : replaceOrAppend(view.children, (line) => line.threadId === threadId, {
          threadId,
          thread: state,
        }),
  };
};

const shownThread = (state: ThreadState): ThreadState =>
  state._tag === "Thread" && state.deleted ? { _tag: "Absent" } : state;

export const isLiveChild = (child: ChildLine): boolean =>
  !child.thread.archived &&
  (child.thread.run.activity === "preparing" ||
    child.thread.run.activity === "working");

export class ThreadDetailView extends Domain.View(
  "ThreadDetailView",
  {
    from: [ThreadIndexView, ApprovalIndexView],
    key: Thread,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: ThreadDetail,
    initial: {
      thread: { _tag: "Absent" },
      approvals: [],
      children: [],
      descendantRequests: [],
    },
    keyOf: {
      ThreadIndexView: {
        own: ({ source }) => source,
        parent: ({ state }) => parentRef(state),
      },
      ApprovalIndexView: {
        own: ({ state }) =>
          threadRefOf(
            Option.map(requested(state), (approval) => approval.threadId)
          ),
        parent: ({ state }) =>
          threadRefOf(Option.flatMap(requested(state), approvalParent)),
        root: ({ state }) =>
          threadRefOf(Option.flatMap(requested(state), approvalRoot)),
      },
    },
    evolve: {
      ThreadIndexView: {
        own: (view, _event, { state }) =>
          state === null ? view : { ...view, thread: shownThread(state) },
        parent: (view, _event, { source, state }) =>
          withChild(view, source.id, state),
      },
      ApprovalIndexView: {
        own: (view, _event, { source, state }) =>
          withOwnApproval(view, source.id, state),
        parent: (view, _event, { source, state }) =>
          withDescendantRequest(view, source.id, state),
        root: (view, _event, { source, state }) =>
          withDescendantRequest(view, source.id, state),
      },
    },
  },
  {
    description:
      "One thread as its chat header, composer, parent banner and work panel show it: its record, its own approvals (pending and recent settled), its children and the requests waiting below it. A deleted thread reads as absent and leaves its parent's children.",
  }
) {}

export const ThreadDetailViewLive = ThreadDetailView.toLayer(
  Effect.succeed((_request, detail) =>
    readThreadFrom(
      detail !== null && detail.thread._tag === "Thread"
        ? detail.thread.origin
        : Option.none()
    )
  )
);
