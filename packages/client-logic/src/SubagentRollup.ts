import type { ThreadId } from "@cairn/protocol/Ids";
import type { RuntimeRequestKind } from "@cairn/protocol/Policy";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Option } from "effect";

import type { ThreadLabel } from "./ThreadState.ts";
import { isRunLive, THREAD_LABELS } from "./ThreadState.ts";

export type SubagentRequest = "approval" | "go" | "input";

const REQUEST_RANK: Readonly<Record<SubagentRequest, number>> = {
  approval: 2,
  go: 1,
  input: 0,
};

export type RollupRow = Pick<
  ThreadShell,
  | "id"
  | "title"
  | "lineage"
  | "activity"
  | "activeRunId"
  | "pendingRuntimeRequest"
>;

export const isSubagentThread = (
  thread: Pick<ThreadShell, "lineage">
): boolean =>
  Option.exists(
    thread.lineage,
    (lineage) => lineage.relationshipToParent === "subagent"
  );

const parentOf = (
  thread: Pick<ThreadShell, "lineage">
): Option.Option<ThreadId> =>
  Option.flatMap(thread.lineage, (lineage) =>
    lineage.relationshipToParent === "subagent"
      ? Option.some(lineage.parentThreadId)
      : Option.none()
  );

const HELD_BY_NO_RUN: ReadonlySet<RuntimeRequestKind> = new Set([
  "brief",
  "criteria",
]);

export const requestOfKind = (kind: RuntimeRequestKind): SubagentRequest => {
  if (kind === "brief") {
    return "go";
  }

  return kind === "user-input" || kind === "sign-in" ? "input" : "approval";
};

export const subagentRequestOf = (
  thread: RollupRow
): Option.Option<SubagentRequest> => {
  if (!isSubagentThread(thread)) {
    return Option.none();
  }

  return Option.flatMap(thread.pendingRuntimeRequest, ({ kind }) =>
    HELD_BY_NO_RUN.has(kind) || isRunLive(thread)
      ? Option.some(requestOfKind(kind))
      : Option.none()
  );
};

const indexById = <T extends RollupRow>(
  threads: ReadonlyArray<T>
): ReadonlyMap<ThreadId, T> =>
  new Map(threads.map((thread) => [thread.id, thread] as const));

export const pendingSubagentRequests = (
  threads: ReadonlyArray<RollupRow>
): ReadonlyMap<ThreadId, SubagentRequest> => {
  const requests = new Map<ThreadId, SubagentRequest>();
  const byId = indexById(threads);

  for (const child of threads) {
    const request = subagentRequestOf(child);

    if (Option.isNone(request)) {
      continue;
    }

    const seen = new Set<ThreadId>([child.id]);
    let parent = parentOf(child);

    while (Option.isSome(parent) && !seen.has(parent.value)) {
      const parentId = parent.value;

      seen.add(parentId);

      const shown = requests.get(parentId);

      if (
        shown === undefined ||
        REQUEST_RANK[request.value] > REQUEST_RANK[shown]
      ) {
        requests.set(parentId, request.value);
      }

      parent = Option.flatMap(
        Option.fromUndefinedOr(byId.get(parentId)),
        parentOf
      );
    }
  }

  return requests;
};

export const subagentRequestFor = (
  requests: ReadonlyMap<ThreadId, SubagentRequest>,
  threadId: ThreadId
): Option.Option<SubagentRequest> =>
  Option.fromUndefinedOr(requests.get(threadId));

export const subagentDescendants = <
  T extends Pick<ThreadShell, "id" | "lineage">,
>(
  threadId: ThreadId,
  threads: ReadonlyArray<T>
): ReadonlyArray<T> => {
  const children = new Map<ThreadId, Array<T>>();

  for (const thread of threads) {
    const parent = parentOf(thread);

    if (Option.isSome(parent)) {
      const siblings = children.get(parent.value);

      if (siblings === undefined) {
        children.set(parent.value, [thread]);
      } else {
        siblings.push(thread);
      }
    }
  }

  const seen = new Set<ThreadId>([threadId]);
  const pending: Array<ThreadId> = [threadId];
  const found: Array<T> = [];

  for (const parent of pending) {
    for (const child of children.get(parent) ?? []) {
      if (!seen.has(child.id)) {
        seen.add(child.id);
        pending.push(child.id);
        found.push(child);
      }
    }
  }

  return found;
};

export const childrenAsking = <T extends RollupRow>(
  threadId: ThreadId,
  threads: ReadonlyArray<T>
): ReadonlyArray<T> =>
  subagentDescendants(threadId, threads).filter((child) =>
    Option.isSome(subagentRequestOf(child))
  );

export const askingLabelOf = (child: RollupRow): ThreadLabel =>
  Option.match(child.pendingRuntimeRequest, {
    onNone: () => THREAD_LABELS.approval,
    onSome: ({ kind }) => THREAD_LABELS[requestOfKind(kind)],
  });

export const sharedAskingLabel = (
  children: ReadonlyArray<RollupRow>
): Option.Option<ThreadLabel> => {
  const kinds = new Set(children.map((child) => askingLabelOf(child).kind));
  const [first] = children;

  return kinds.size === 1 && first !== undefined
    ? Option.some(askingLabelOf(first))
    : Option.none();
};

export const childInputsTitle = (
  children: ReadonlyArray<RollupRow>
): string => {
  const subject =
    children.length === 1 ? "Subagent" : `${children.length} subagents`;

  return Option.match(sharedAskingLabel(children), {
    onNone: () => `${subject} need you`,
    onSome: (label) => `${subject} · ${label.word}`,
  });
};

export const sidebarRowThreadId = (
  threadId: ThreadId,
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "lineage">>
): ThreadId => {
  const byId = new Map(threads.map((thread) => [thread.id, thread] as const));
  const visited = new Set<ThreadId>();
  let current = Option.fromUndefinedOr(byId.get(threadId));

  while (Option.isSome(current) && isSubagentThread(current.value)) {
    const thread = current.value;
    const parent = parentOf(thread);

    if (Option.isNone(parent) || visited.has(thread.id)) {
      return threadId;
    }

    visited.add(thread.id);
    current = Option.fromUndefinedOr(byId.get(parent.value));
  }

  return Option.match(current, {
    onNone: () => threadId,
    onSome: (thread) => thread.id,
  });
};

export interface ParentBanner<T> {
  readonly title: string;
  readonly children: ReadonlyArray<T>;
  readonly first: T;
  readonly request: SubagentRequest;
  readonly label: Option.Option<ThreadLabel>;
}

export const parentBannerOf = <T extends RollupRow>(
  threadId: ThreadId,
  threads: ReadonlyArray<T>
): Option.Option<ParentBanner<T>> => {
  const thread = threads.find((each) => each.id === threadId);

  if (thread === undefined || Option.isSome(thread.pendingRuntimeRequest)) {
    return Option.none();
  }

  const children = childrenAsking(threadId, threads);
  const [first] = children;

  if (first === undefined) {
    return Option.none();
  }

  return Option.map(subagentRequestOf(first), (request) => ({
    title: childInputsTitle(children),
    children,
    first,
    request,
    label: sharedAskingLabel(children),
  }));
};
