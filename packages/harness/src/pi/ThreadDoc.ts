import { ThreadId } from "@cairn/domain/Ids";
import {
  DEFAULT_PERMISSIONS,
  PermissionMode,
  ToolName,
} from "@cairn/domain/Types";
import type { Permissions } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import { defineDoc } from "@earendil-works/pi-durable";
import type {
  ConversationId,
  DocumentReader,
  JsonObject,
} from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";

export type ThreadDocState = JsonObject & {
  threadId: string | null;
  permissions: { mode: string; allow: Array<string> };
};

export const THREAD_DOC_KIND = "cairn.thread";

export const ThreadDoc = defineDoc<ThreadDocState>({
  kind: THREAD_DOC_KIND,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    threadId: null,
    permissions: {
      mode: DEFAULT_PERMISSIONS.mode,
      allow: [...DEFAULT_PERMISSIONS.allow],
    },
  }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 32,
});

const StoredPermissions = Schema.Struct({
  mode: PermissionMode,
  allow: Schema.Array(ToolName),
});

const decodePermissions = Schema.decodeUnknownOption(StoredPermissions);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export const threadStateOf = (
  threadId: ThreadId,
  permissions: Permissions
): ThreadDocState => ({
  threadId,
  permissions: { mode: permissions.mode, allow: [...permissions.allow] },
});

export interface ThreadBinding {
  readonly threadId: Option.Option<ThreadId>;
  readonly permissions: Permissions;
}

export const FAIL_CLOSED_PERMISSIONS: Permissions = {
  mode: "approval-required",
  allow: [],
};

export const bindingOf = (
  state: Readonly<ThreadDocState> | undefined
): ThreadBinding => ({
  threadId: Option.flatMap(Option.fromUndefinedOr(state), (found) =>
    decodeThreadId(found.threadId)
  ),
  permissions:
    state === undefined
      ? DEFAULT_PERMISSIONS
      : Option.getOrElse(
          decodePermissions(state.permissions),
          () => FAIL_CLOSED_PERMISSIONS
        ),
});

export const readThreadBinding = async (
  reader: Pick<DocumentReader, "snapshot">,
  conversationId: ConversationId,
  context: ChordContext
): Promise<ThreadBinding> =>
  bindingOf(await reader.snapshot(ThreadDoc, conversationId, context));
