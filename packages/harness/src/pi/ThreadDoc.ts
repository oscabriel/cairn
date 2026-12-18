import { SkillName } from "@cairn/domain/aggregates/Thread";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import type { ConversationSpec } from "@cairn/domain/Ports";
import {
  DEFAULT_PERMISSIONS,
  isReadOnlyMode,
  PermissionMode,
  READ_ONLY_MODE,
  ThreadRole,
  Title,
  ToolName,
} from "@cairn/domain/Types";
import type { Permissions } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc } from "@earendil-works/pi-durable";
import type {
  ConversationId,
  DocumentReader,
  JsonObject,
} from "@earendil-works/pi-durable";
import { Option, Predicate, Schema } from "effect";

export type ThreadDocState = JsonObject & {
  threadId: string | null;
  permissions: { mode: string; allow: Array<string> };
  role: string | null;
  origin: string | null;
  projectTitle: string | null;
  interaction: string;
  disabledSkills: Array<string>;
};

export const THREAD_DOC_VERSION = 4;

export const NOT_IN_PLAN_MODE = "default";

const HELD_BY_PLAN_MODE = "plan";

const StoredPermissions = Schema.Struct({
  mode: PermissionMode,
  allow: Schema.Array(ToolName),
});

const decodePermissions = Schema.decodeUnknownOption(StoredPermissions);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const decodeRole = Schema.decodeUnknownOption(ThreadRole);

const decodeOrigin = Schema.decodeUnknownOption(BrainId);

const decodeTitle = Schema.decodeUnknownOption(Title);

const decodeDisabledSkills = Schema.decodeUnknownOption(
  Schema.Array(SkillName)
);

const disabledSkillsOf = (value: JsonValue | undefined): Array<string> =>
  Option.match(decodeDisabledSkills(value), {
    onNone: () => [],
    onSome: (names) => [...names],
  });

export type ThreadDocSpec = Pick<
  ConversationSpec,
  "threadId" | "permissions" | "role" | "origin" | "projectTitle"
>;

export const threadStateOf = (spec: ThreadDocSpec): ThreadDocState => ({
  threadId: spec.threadId,
  permissions: {
    mode: spec.permissions.mode,
    allow: [...spec.permissions.allow],
  },
  role: spec.role,
  origin: Option.getOrNull(spec.origin),
  projectTitle: Option.getOrNull(spec.projectTitle),
  interaction: NOT_IN_PLAN_MODE,
  disabledSkills: [],
});

export interface ThreadBinding {
  readonly threadId: Option.Option<ThreadId>;
  readonly permissions: Permissions;
  readonly role: Option.Option<ThreadRole>;
  readonly roleInvalid: boolean;
  readonly origin: Option.Option<BrainId>;
  readonly projectTitle: Option.Option<Title>;
  readonly disabledSkills: ReadonlyArray<string>;
}

export const FAIL_CLOSED_PERMISSIONS: Permissions = {
  mode: READ_ONLY_MODE,
  allow: [],
};

const storedString = (value: JsonValue | undefined): string | null =>
  Predicate.isString(value) ? value : null;

export const migrateThreadDoc = (
  value: JsonObject,
  fromVersion: number
): ThreadDocState => ({
  threadId: storedString(value.threadId),
  permissions: Option.match(decodePermissions(value.permissions), {
    onNone: () => ({ mode: FAIL_CLOSED_PERMISSIONS.mode, allow: [] }),
    onSome: (permissions) => ({
      mode: permissions.mode,
      allow: [...permissions.allow],
    }),
  }),
  role: fromVersion >= 2 ? storedString(value.role) : null,
  origin: fromVersion >= 2 ? storedString(value.origin) : null,
  projectTitle: fromVersion >= 2 ? storedString(value.projectTitle) : null,
  interaction:
    fromVersion < 3 || value.interaction === NOT_IN_PLAN_MODE
      ? NOT_IN_PLAN_MODE
      : HELD_BY_PLAN_MODE,
  disabledSkills:
    fromVersion >= 4 ? disabledSkillsOf(value.disabledSkills) : [],
});

export const THREAD_DOC_KIND = "cairn.thread";

export const ThreadDoc = defineDoc<ThreadDocState>({
  kind: THREAD_DOC_KIND,
  version: THREAD_DOC_VERSION,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    threadId: null,
    permissions: {
      mode: DEFAULT_PERMISSIONS.mode,
      allow: [...DEFAULT_PERMISSIONS.allow],
    },
    role: null,
    origin: null,
    projectTitle: null,
    interaction: NOT_IN_PLAN_MODE,
    disabledSkills: [],
  }),
  migrate: migrateThreadDoc,
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 32,
});

const permissionsOf = (state: Readonly<ThreadDocState>): Permissions => {
  const stored = Option.getOrElse(
    decodePermissions(state.permissions),
    () => FAIL_CLOSED_PERMISSIONS
  );

  return state.interaction === NOT_IN_PLAN_MODE
    ? stored
    : { ...stored, mode: READ_ONLY_MODE };
};

export const narrowToReadOnly = (state: ThreadDocState): boolean => {
  const bound = permissionsOf(state);

  if (isReadOnlyMode(bound.mode)) {
    return false;
  }

  state.permissions = { mode: READ_ONLY_MODE, allow: [...bound.allow] };

  return true;
};

export const bindingOf = (
  state: Readonly<ThreadDocState> | undefined
): ThreadBinding => ({
  threadId: Option.flatMap(Option.fromUndefinedOr(state), (found) =>
    decodeThreadId(found.threadId)
  ),
  role: Option.flatMap(Option.fromUndefinedOr(state), (found) =>
    decodeRole(found.role)
  ),
  roleInvalid:
    state !== undefined &&
    Predicate.isNotNullish(state.role) &&
    Option.isNone(decodeRole(state.role)),
  origin: Option.flatMap(Option.fromUndefinedOr(state), (found) =>
    decodeOrigin(found.origin)
  ),
  projectTitle: Option.flatMap(Option.fromUndefinedOr(state), (found) =>
    decodeTitle(found.projectTitle)
  ),
  permissions: state === undefined ? DEFAULT_PERMISSIONS : permissionsOf(state),
  disabledSkills:
    state === undefined ? [] : disabledSkillsOf(state.disabledSkills),
});

export const readThreadBinding = async (
  reader: Pick<DocumentReader, "snapshot">,
  conversationId: ConversationId,
  context: ChordContext
): Promise<ThreadBinding> =>
  bindingOf(await reader.snapshot(ThreadDoc, conversationId, context));
