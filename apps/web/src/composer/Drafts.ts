import {
  defaultProjectOf,
  folderProjectsByRecent,
  projectThreadToOpen,
} from "@cairn/client-logic/ProjectThread";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { RuntimeMode } from "@cairn/protocol/Policy";
import type { ProjectShell } from "@cairn/protocol/Shell";
import { Array, Effect, Option, Predicate, Record, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

import {
  applyRecordChanges,
  mergeRecord,
  mergeStored,
  readShared,
  recordChanges,
  persistedRecord,
} from "../storage/TabChanges.ts";
import type { LastRead, Loaded, Synced } from "../storage/TabChanges.ts";
import {
  ComposerSettings,
  ComposerTarget,
  Draft,
  emptyDraft,
} from "./Model.ts";
import type { Model } from "./Model.ts";

export const DRAFTS_STORAGE_KEY = "cairn:composer-drafts:v1";

export const SETTINGS_STORAGE_KEY = "cairn:composer-settings:v1";

export const DRAFT_SAVE_DEBOUNCE_MS = 300;

export const SCRATCH_DRAFT_KEY = "scratch";

export const draftKey = (model: Model): Option.Option<string> =>
  ComposerTarget.match(model.context.target, {
    None: () => Option.none(),
    Home: () => Option.map(model.homeDraftId, (id) => `draft:${id}`),
    Draft: ({ draftId }) => Option.some(`draft:${draftId}`),
    Thread: ({ threadId }) => Option.some(`thread:${threadId}`),
    Scratch: () => Option.some(SCRATCH_DRAFT_KEY),
  });

export const isScratchTarget = (model: Model): boolean =>
  Predicate.isTagged(model.context.target, "Scratch");

export const shownNotice = (model: Model): Option.Option<string> =>
  Option.map(
    Option.filter(model.notice, (notice) =>
      Option.match(notice.draftKey, {
        onNone: () => true,
        onSome: (key) => Option.contains(draftKey(model), key),
      })
    ),
    (notice) => notice.text
  );

export const draftThreadId = (model: Model): Option.Option<string> =>
  ComposerTarget.match(model.context.target, {
    None: () => Option.none(),
    Home: () => model.homeDraftId,
    Draft: ({ draftId }) => Option.some(draftId),
    Thread: () => Option.none(),
    Scratch: () => Option.none(),
  });

export const isDraftTarget = (model: Model): boolean =>
  ComposerTarget.match(model.context.target, {
    None: () => false,
    Home: () => true,
    Draft: () => true,
    Thread: () => false,
    Scratch: ({ threadId }) => Option.isNone(threadId),
  });

export const activeDraft = (model: Model): Draft =>
  Option.getOrElse(
    Option.flatMap(draftKey(model), (key) => Record.get(model.drafts, key)),
    () => emptyDraft
  );

export const canPickRuntimeMode = (model: Model): boolean =>
  isDraftTarget(model) && !isScratchTarget(model);

export const runtimeModeOf = (model: Model): RuntimeMode =>
  canPickRuntimeMode(model)
    ? activeDraft(model).runtimeMode
    : Option.match(model.context.thread, {
        onNone: () => "full-access",
        onSome: (thread) => thread.runtimeMode,
      });

const isEmpty = (draft: Draft): boolean =>
  draft.text.length === 0 &&
  draft.attachments.length === 0 &&
  Option.isNone(draft.model) &&
  Option.isNone(draft.thinking) &&
  Option.isNone(draft.projectId) &&
  Option.isNone(draft.baseBranch) &&
  draft.envMode === "local" &&
  draft.runtimeMode === "full-access";

export const modifyActiveDraft = (
  model: Model,
  change: (draft: Draft) => Draft
): Model =>
  Option.match(draftKey(model), {
    onNone: () => model,
    onSome: (key) => {
      const next = change(activeDraft(model));

      const drafts = isEmpty(next)
        ? Record.remove(model.drafts, key)
        : Record.set(model.drafts, key, next);

      return { ...model, drafts, draftsVersion: model.draftsVersion + 1 };
    },
  });

export const pickableProjects = (model: Model): ReadonlyArray<ProjectShell> =>
  folderProjectsByRecent(model.context.projects);

export const draftProject = (model: Model): Option.Option<ProjectShell> => {
  if (isScratchTarget(model)) {
    return Option.none();
  }

  const draft = activeDraft(model);

  return Option.orElse(
    Option.flatMap(draft.projectId, (id) =>
      Array.findFirst(model.context.projects, (project) => project.id === id)
    ),
    () => defaultProjectOf(model.context.projects)
  );
};

export const draftProjectThread = (model: Model): Option.Option<ThreadId> =>
  isDraftTarget(model)
    ? Option.flatMap(draftProject(model), projectThreadToOpen)
    : Option.none();

export const targetProject = (model: Model): Option.Option<ProjectShell> =>
  isDraftTarget(model)
    ? draftProject(model)
    : Option.flatMap(model.context.thread, (thread) =>
        Array.findFirst(
          model.context.projects,
          (project) => project.id === thread.projectId
        )
      );

const persistedDrafts = persistedRecord(Schema.toCodecJson(Draft));

const SettingsJson = Schema.fromJsonString(
  Schema.toCodecJson(ComposerSettings)
);

const decodeSettings = Schema.decodeEffect(SettingsJson);

const encodeSettings = Schema.encodeEffect(SettingsJson);

export const readDrafts: Effect.Effect<
  Loaded<Record<string, Draft>>,
  never,
  KeyValueStore.KeyValueStore
> = readShared(DRAFTS_STORAGE_KEY, persistedDrafts);

export const readDraftsFrom = (
  store: KeyValueStore.KeyValueStore
): Effect.Effect<Loaded<Record<string, Draft>>> =>
  Effect.provideService(readDrafts, KeyValueStore.KeyValueStore, store);

const draftEquivalence = Schema.toEquivalence(Draft);

const draftChanges = recordChanges(draftEquivalence);

export const saveDrafts = (
  base: Record<string, Draft>,
  read: Option.Option<LastRead>,
  drafts: Record<string, Draft>
): Effect.Effect<
  Option.Option<Synced<Record<string, Draft>>>,
  never,
  KeyValueStore.KeyValueStore
> =>
  mergeStored(
    DRAFTS_STORAGE_KEY,
    persistedDrafts,
    read,
    mergeRecord(draftEquivalence)(base, drafts)
  );

export const saveDraftsTo = (
  store: KeyValueStore.KeyValueStore,
  base: Record<string, Draft>,
  read: Option.Option<LastRead>,
  drafts: Record<string, Draft>
): Effect.Effect<Option.Option<Synced<Record<string, Draft>>>> =>
  Effect.provideService(
    saveDrafts(base, read, drafts),
    KeyValueStore.KeyValueStore,
    store
  );

export const rebaseDrafts = (
  written: Record<string, Draft>,
  mine: Record<string, Draft>,
  stored: Record<string, Draft>
): Record<string, Draft> =>
  applyRecordChanges(stored, draftChanges(written, mine));

export const loadSettings = (
  fallback: ComposerSettings
): Effect.Effect<ComposerSettings, never, KeyValueStore.KeyValueStore> =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const saved = yield* store.get(SETTINGS_STORAGE_KEY);

    return yield* Option.match(Option.fromUndefinedOr(saved), {
      onNone: () => Effect.succeed(fallback),
      onSome: decodeSettings,
    });
  }).pipe(Effect.orElseSucceed(() => fallback));

export const loadSettingsFrom = (
  store: KeyValueStore.KeyValueStore,
  fallback: ComposerSettings
): Effect.Effect<ComposerSettings> =>
  Effect.provideService(
    loadSettings(fallback),
    KeyValueStore.KeyValueStore,
    store
  );

export const saveSettings = (
  settings: ComposerSettings
): Effect.Effect<boolean, never, KeyValueStore.KeyValueStore> =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const json = yield* encodeSettings(settings);

    yield* store.set(SETTINGS_STORAGE_KEY, json);

    return true;
  }).pipe(Effect.orElseSucceed(() => false));

export const saveSettingsTo = (
  store: KeyValueStore.KeyValueStore,
  settings: ComposerSettings
): Effect.Effect<boolean> =>
  Effect.provideService(
    saveSettings(settings),
    KeyValueStore.KeyValueStore,
    store
  );
