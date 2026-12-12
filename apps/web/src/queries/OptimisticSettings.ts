import type * as DomainEffectUI from "@alchemy.run/domain/EffectUI";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { CairnApi } from "@cairn/domain/CairnApi";
import type { ThreadId } from "@cairn/domain/Ids";
import type { ModelSpec, Permissions, Title } from "@cairn/domain/Types";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type {
  ShellSidebar,
  SidebarThread,
} from "@cairn/domain/views/ShellSidebarView";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { Option } from "effect";

type CairnQueries = DomainEffectUI.QueriesOf<typeof CairnApi>;

type RecordChange = (thread: ThreadRecord) => ThreadRecord;

type RowChange = (thread: SidebarThread) => SidebarThread;

interface Titled {
  readonly title: Option.Option<Title>;
}

interface Modelled {
  readonly model: Option.Option<ModelSpec>;
}

const retitled =
  (title: Title) =>
  <Thread extends Titled>(thread: Thread): Thread => ({
    ...thread,
    title: Option.some(title),
  });

const remodelled =
  (model: ModelSpec) =>
  <Thread extends Modelled>(thread: Thread): Thread => ({
    ...thread,
    model: Option.some(model),
  });

const repermitted =
  (permissions: Permissions): RecordChange =>
  (thread) => ({ ...thread, permissions });

const changedDetail = (
  detail: ThreadDetail,
  shownThreadId: ThreadId,
  threadId: ThreadId,
  change: RecordChange
): ThreadDetail => ({
  ...detail,
  thread:
    shownThreadId === threadId && detail.thread._tag === "Thread"
      ? change(detail.thread)
      : detail.thread,
  children: detail.children.map((child) =>
    child.threadId === threadId
      ? { ...child, thread: change(child.thread) }
      : child
  ),
});

const changedSidebar = (
  sidebar: ShellSidebar,
  threadId: ThreadId,
  change: RowChange
): ShellSidebar =>
  shellSidebarOf({
    ...sidebar,
    threads: sidebar.threads.map((thread) =>
      thread.threadId === threadId ? change(thread) : thread
    ),
  });

const detailPatch = (
  queries: CairnQueries,
  threadId: ThreadId,
  change: RecordChange
) =>
  queries.ThreadDetailView.patchAll((snapshot, { key }) => ({
    ...snapshot,
    state: Option.map(snapshot.state, (detail) =>
      changedDetail(detail, key, threadId, change)
    ),
  }));

const sidebarPatch = (
  queries: CairnQueries,
  threadId: ThreadId,
  change: RowChange
) =>
  queries.ShellSidebarView.patchAll((snapshot) => ({
    ...snapshot,
    state: Option.map(snapshot.state, (sidebar) =>
      changedSidebar(sidebar, threadId, change)
    ),
  }));

export const OptimisticSettings = {
  RenameThread: {
    optimistic: ({ input }, queries) => [
      detailPatch(queries, input.threadId, retitled(input.title)),
      sidebarPatch(queries, input.threadId, retitled(input.title)),
    ],
  },
  SetModel: {
    optimistic: ({ input }, queries) => [
      detailPatch(queries, input.threadId, remodelled(input.model)),
      sidebarPatch(queries, input.threadId, remodelled(input.model)),
    ],
  },
  SetPermissions: {
    optimistic: ({ input }, queries) => [
      detailPatch(queries, input.threadId, repermitted(input.permissions)),
    ],
  },
  SetInteractionMode: {
    optimistic: ({ input }, queries) => [
      detailPatch(queries, input.threadId, (thread) => ({
        ...thread,
        interaction: input.interaction,
      })),
    ],
  },
  SetToolSwitches: {
    optimistic: ({ input }, queries) => [
      detailPatch(queries, input.threadId, (thread) => ({
        ...thread,
        toolSwitches: input.toolSwitches,
      })),
    ],
  },
} satisfies NonNullable<
  DomainEffectUI.MakeOptions<typeof CairnApi>["commands"]
>;
