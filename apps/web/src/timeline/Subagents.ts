import type { SubagentRequest } from "@cairn/client-logic/SubagentRollup";
import { pendingSubagentRequests } from "@cairn/client-logic/SubagentRollup";
import type { SubagentLink } from "@cairn/client-logic/SubagentRuntime";
import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ShellSnapshot, ThreadShell } from "@cairn/protocol/Shell";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import type { Child } from "../ui/Child.ts";
import type { Message } from "./Message.ts";
import type { ThreadUi } from "./Model.ts";
import type { ListItem } from "./Rows.ts";

export interface SubagentsItem {
  readonly kind: "subagents";
  readonly id: string;
  readonly createdAt: number;
  readonly links: ReadonlyArray<SubagentLink>;
  readonly expanded: boolean;
}

export interface ParentLinkItem {
  readonly kind: "parent-link";
  readonly id: typeof PARENT_LINK_ID;
  readonly parentThreadId: ThreadId;
}

export const PARENT_LINK_ID = "subagent-parent";

export const subagentGroupId = (callId: string): string =>
  `subagents:${callId}`;

export interface SubagentShells {
  readonly children: ReadonlyMap<ThreadId, ThreadShell>;
  readonly requests: ReadonlyMap<ThreadId, SubagentRequest>;
  readonly parentTitle: Option.Option<string>;
}

export interface SubagentRowViews {
  readonly group: (
    h: Html.H<Message>,
    item: SubagentsItem,
    shells: SubagentShells,
    toggle: Message
  ) => Child<Message>;
  readonly parentLink: (
    h: Html.H<Message>,
    item: ParentLinkItem,
    shells: SubagentShells
  ) => Child<Message>;
  readonly items: (
    items: ReadonlyArray<ListItem>,
    state: Option.Option<ThreadViewState>,
    ui: ThreadUi
  ) => ReadonlyArray<ListItem>;
  readonly keys: (
    state: Option.Option<ThreadViewState>
  ) => ReadonlyArray<string>;
}

const registered = new Map<"views", SubagentRowViews>();

export const registerSubagentRowViews = (views: SubagentRowViews): void => {
  registered.set("views", views);
};

export const subagentRowViews = (): Option.Option<SubagentRowViews> =>
  Option.fromUndefinedOr(registered.get("views"));

interface ShellsMemo {
  readonly snapshot: ShellSnapshot;
  readonly threadId: string;
  readonly shells: SubagentShells;
}

const shellsMemo = new Map<"last", ShellsMemo>();

const sameRows = (
  a: ReadonlyMap<ThreadId, ThreadShell>,
  b: ReadonlyMap<ThreadId, ThreadShell>
): boolean =>
  a.size === b.size && [...a].every(([id, row]) => b.get(id) === row);

const sameRequests = (
  a: ReadonlyMap<ThreadId, SubagentRequest>,
  b: ReadonlyMap<ThreadId, SubagentRequest>
): boolean =>
  a.size === b.size && [...a].every(([id, request]) => b.get(id) === request);

const NO_SHELLS: SubagentShells = {
  children: new Map(),
  requests: new Map(),
  parentTitle: Option.none(),
};

const deriveShells = (
  snapshot: ShellSnapshot,
  threadId: string
): SubagentShells => {
  const children = new Map(
    snapshot.threads.flatMap((thread) =>
      Option.exists(
        thread.lineage,
        (lineage) => lineage.parentThreadId === threadId
      )
        ? [[thread.id, thread] as const]
        : []
    )
  );

  const all = pendingSubagentRequests(snapshot.threads);

  const requests = new Map(
    [...children.keys()].flatMap((id) => {
      const request = all.get(id);

      return request === undefined ? [] : [[id, request] as const];
    })
  );

  const open = snapshot.threads.find((thread) => thread.id === threadId);

  const parentTitle = Option.flatMap(
    Option.flatMap(Option.fromUndefinedOr(open), (thread) => thread.lineage),
    (lineage) =>
      Option.map(
        Option.fromUndefinedOr(
          snapshot.threads.find(
            (thread) => thread.id === lineage.parentThreadId
          )
        ),
        (parent) => parent.title
      )
  );

  return { children, requests, parentTitle };
};

export const subagentShellsOf = (
  shell: Option.Option<ShellSnapshot>,
  threadId: string
): SubagentShells => {
  if (Option.isNone(shell)) {
    return NO_SHELLS;
  }

  const last = shellsMemo.get("last");

  if (last?.snapshot === shell.value && last.threadId === threadId) {
    return last.shells;
  }

  const derived = deriveShells(shell.value, threadId);

  const shells =
    last !== undefined &&
    last.threadId === threadId &&
    sameRows(last.shells.children, derived.children) &&
    sameRequests(last.shells.requests, derived.requests) &&
    Option.getOrUndefined(last.shells.parentTitle) ===
      Option.getOrUndefined(derived.parentTitle)
      ? last.shells
      : derived;

  shellsMemo.set("last", { snapshot: shell.value, threadId, shells });

  return shells;
};

export const withSubagentItems = (
  items: ReadonlyArray<ListItem>,
  state: Option.Option<ThreadViewState>,
  ui: ThreadUi
): ReadonlyArray<ListItem> =>
  Option.match(subagentRowViews(), {
    onNone: () => items,
    onSome: (views) => views.items(items, state, ui),
  });

export const subagentKeysOf = (
  state: Option.Option<ThreadViewState>
): ReadonlyArray<string> =>
  Option.match(subagentRowViews(), {
    onNone: () => [],
    onSome: (views) => views.keys(state),
  });

const someShells = new WeakMap<SubagentShells, Option.Option<SubagentShells>>();

export const subagentRowsInput = (
  shell: Option.Option<ShellSnapshot>,
  threadId: string
): Option.Option<SubagentShells> => {
  const shells = subagentShellsOf(shell, threadId);
  const known = someShells.get(shells);

  if (known !== undefined) {
    return known;
  }

  const input = Option.some(shells);

  someShells.set(shells, input);

  return input;
};
