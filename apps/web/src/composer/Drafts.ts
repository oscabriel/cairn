// Ported in shape from github.com/pingdotgg/t3code, apps/web/src/composerDraftStore.ts at
// fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92 (shape only, no code): drafts live in localStorage per
// thread or draft id, written after a 300 ms pause and on `pagehide`, with attachments kept as ids
// rather than data. Changed: Cairn's record is small (plan D28) and keyed `cairn:composer-drafts:v1`,
// and a save writes only the drafts this tab changed, so tabs keep each other's (`TabChanges.ts`).
//
// MIT License. Copyright (c) 2026 T3 Tools Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
// associated documentation files (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
// NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
// OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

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

/**
 * The localStorage key every draft is saved under, as one JSON object of `Draft`s by draft key. Add
 * a field to `Draft` as optional, or a literal, and an older build keeps the drafts it cannot decode
 * as stored (`TabChanges.ts`); change what a stored field means, or the object's outer shape, and
 * bump the version.
 */
export const DRAFTS_STORAGE_KEY = "cairn:composer-drafts:v1";

/** The localStorage key of the composer's settings. */
export const SETTINGS_STORAGE_KEY = "cairn:composer-settings:v1";

/** How long typing must pause before drafts are written. */
export const DRAFT_SAVE_DEBOUNCE_MS = 300;

/**
 * The scratch overlay's draft key: one key, whichever scratch thread it holds, so a draft typed
 * before the first message, or kept across a clear, stays the overlay's (U-16).
 */
export const SCRATCH_DRAFT_KEY = "scratch";

/** The key of the draft the composer edits now, or none when it has no target yet. */
export const draftKey = (model: Model): Option.Option<string> =>
  ComposerTarget.match(model.context.target, {
    None: () => Option.none(),
    Home: () => Option.map(model.homeDraftId, (id) => `draft:${id}`),
    Draft: ({ draftId }) => Option.some(`draft:${draftId}`),
    Thread: ({ threadId }) => Option.some(`thread:${threadId}`),
    Scratch: () => Option.some(SCRATCH_DRAFT_KEY),
  });

/** True while the composer serves the scratch overlay. */
export const isScratchTarget = (model: Model): boolean =>
  Predicate.isTagged(model.context.target, "Scratch");

/** The notice to show now: one about the open draft, or one about no one draft. */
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

/** The draft id a new thread launches with: the URL's draft, or the home hero's. */
export const draftThreadId = (model: Model): Option.Option<string> =>
  ComposerTarget.match(model.context.target, {
    None: () => Option.none(),
    Home: () => model.homeDraftId,
    Draft: ({ draftId }) => Option.some(draftId),
    Thread: () => Option.none(),
    Scratch: () => Option.none(),
  });

/** True when the composer writes a thread that does not exist yet, the scratch thread's included. */
export const isDraftTarget = (model: Model): boolean =>
  ComposerTarget.match(model.context.target, {
    None: () => false,
    Home: () => true,
    Draft: () => true,
    Thread: () => false,
    Scratch: ({ threadId }) => Option.isNone(threadId),
  });

/** The draft the composer edits now; an untouched draft is empty. */
export const activeDraft = (model: Model): Draft =>
  Option.getOrElse(
    Option.flatMap(draftKey(model), (key) => Record.get(model.drafts, key)),
    () => emptyDraft
  );

/**
 * True when the open draft's runtime mode can be picked: a draft's can, an open thread's cannot,
 * and neither can the scratch thread's, which always launches with full access (`runtimeModeOf`).
 */
export const canPickRuntimeMode = (model: Model): boolean =>
  isDraftTarget(model) && !isScratchTarget(model);

/**
 * The runtime mode the composer's target runs in: the draft's own, the open thread's, or full
 * access. The scratch thread always runs with full access: the overlay has nothing to answer an
 * approval with, since the request card serves the routed page's thread.
 */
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

/** The Model with the active draft changed by `change`; an emptied draft is dropped. */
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

/** The folder projects the hero offers, most recently updated first. */
export const pickableProjects = (model: Model): ReadonlyArray<ProjectShell> =>
  folderProjectsByRecent(model.context.projects);

/**
 * The project a new thread launches in: the one the draft chose while it still exists, else the
 * hero's default (the most recently updated folder project), so a draft whose project was removed
 * names and launches in the default rather than quietly in the scratch project. None when there is
 * no project (the hero then offers to start without one).
 */
export const draftProject = (model: Model): Option.Option<ProjectShell> => {
  // The scratch thread's first message launches in the scratch project, made for it.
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

/**
 * The live project thread a draft's send opens instead of launching (ADR 0048): its project's,
 * while the composer writes a draft. None outside a draft, in the scratch project, or in a folder
 * project with no project thread yet, where the send launches the first one.
 */
export const draftProjectThread = (model: Model): Option.Option<ThreadId> =>
  isDraftTarget(model)
    ? Option.flatMap(draftProject(model), projectThreadToOpen)
    : Option.none();

/** The project of the composer's target: a draft's project or the open thread's. */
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

/**
 * Reads every saved draft this build can decode, and whether to tell the user storage holds drafts it
 * cannot (once for each, `readShared`). Missing storage is no drafts: typing must never wait on it.
 * A draft this build cannot decode, or a value it cannot read at all, is left as stored; a draft this
 * tab then writes in the same thread replaces it.
 */
export const readDrafts: Effect.Effect<
  Loaded<Record<string, Draft>>,
  never,
  KeyValueStore.KeyValueStore
> = readShared(DRAFTS_STORAGE_KEY, persistedDrafts);

/** Reads every saved draft from `store`, for Commands whose Layer captured it. */
export const readDraftsFrom = (
  store: KeyValueStore.KeyValueStore
): Effect.Effect<Loaded<Record<string, Draft>>> =>
  Effect.provideService(readDrafts, KeyValueStore.KeyValueStore, store);

const draftEquivalence = Schema.toEquivalence(Draft);

const draftChanges = recordChanges(draftEquivalence);

/**
 * Writes the drafts this tab changed or removed since `base` (the drafts as it last read or wrote
 * them, at `read`) into what storage holds now, so another tab's drafts are kept, and writes back a
 * draft of this tab's that another tab's write dropped without removing it, unless storage was
 * cleared or the read is too old to tell (`mergeStored`). Answers what storage holds afterwards, or
 * none when storage refused.
 */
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

/** Writes the drafts to `store`, for Commands whose Layer captured it. */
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

/**
 * This tab's drafts once storage holds `stored`: what it changed since `written` (the drafts it
 * last wrote or read) stays, and every other draft is as stored, so other tabs' writes show here.
 */
export const rebaseDrafts = (
  written: Record<string, Draft>,
  mine: Record<string, Draft>,
  stored: Record<string, Draft>
): Record<string, Draft> =>
  applyRecordChanges(stored, draftChanges(written, mine));

/** Reads the composer's settings, falling back to the defaults. */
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

/** Reads the composer's settings from `store`, for Commands whose Layer captured it. */
export const loadSettingsFrom = (
  store: KeyValueStore.KeyValueStore,
  fallback: ComposerSettings
): Effect.Effect<ComposerSettings> =>
  Effect.provideService(
    loadSettings(fallback),
    KeyValueStore.KeyValueStore,
    store
  );

/** Writes the composer's settings; false when storage refused. */
export const saveSettings = (
  settings: ComposerSettings
): Effect.Effect<boolean, never, KeyValueStore.KeyValueStore> =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const json = yield* encodeSettings(settings);

    yield* store.set(SETTINGS_STORAGE_KEY, json);

    return true;
  }).pipe(Effect.orElseSucceed(() => false));

/** Writes the composer's settings to `store`, for Commands whose Layer captured it. */
export const saveSettingsTo = (
  store: KeyValueStore.KeyValueStore,
  settings: ComposerSettings
): Effect.Effect<boolean> =>
  Effect.provideService(
    saveSettings(settings),
    KeyValueStore.KeyValueStore,
    store
  );
