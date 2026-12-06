// Values the composer's tests share: a project, a thread row, a model catalog, a Model informed
// with them, and a scene and a story of the composer started from a Model, with the start-up reads
// answered and the attachments component's value given. Only tests and the dev-only look catalogue
// (its scratch overlay specimens) import this module.

import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import type { ModelCatalog } from "@cairn/protocol/Models";
import {
  BARE_ROW_FIELDS,
  ProjectShell,
  ThreadShell,
} from "@cairn/protocol/Shell";
import type { SkillSummary } from "@cairn/protocol/Skills";
import { DateTime, Effect, Option } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Story } from "effect/ui/testing";

import { AttachmentsComponent } from "../attachments/Attachments.ts";
import * as Attachments from "../attachments/Model.ts";
import { AttachmentPaste } from "../attachments/Paste.ts";
import { DetectPlatform, LoadDrafts, LoadSettings } from "./Command.ts";
import { draftKey } from "./Drafts.ts";
import { ComposerInput } from "./Editor.ts";
import { MeasureFooter } from "./Footer.ts";
import { KeepDrawerRoom } from "./HeroDrawerRoom.ts";
import { ComposerEvents, Message } from "./Message.ts";
import {
  ComposerTarget,
  defaultSettings,
  emptyContext,
  initial,
  propsFor,
} from "./Model.ts";
import type { ComposerContext, ComposerProps, Model } from "./Model.ts";
import { inform, reportedDraftsOf, update } from "./Update.ts";
import type { ComposerStep } from "./Update.ts";
import { ComposerNoDeps } from "./View.ts";

const at = DateTime.makeUnsafe("2026-10-22T08:00:00Z");

/** A folder project. */
export const project: ProjectShell = ProjectShell.make({
  id: ProjectId.make("prj_cairn"),
  title: "cairn",
  kind: "folder",
  workspaceRoot: "/home/user/cairn",
  repository: Option.some("oscabriel/cairn"),
  defaultModel: Option.none(),
  projectThreadId: Option.none(),
  createdAt: at,
  updatedAt: at,
});

/** The thread the Thread target opens. */
export const threadId = ThreadId.make("019a0000-0000-7000-8000-000000000a01");

/** A second thread, for draft separation. */
export const otherThreadId = ThreadId.make(
  "019a0000-0000-7000-8000-000000000a02"
);

/** An idle thread row in `project`. */
export const thread = (id: ThreadId = threadId): ThreadShell =>
  ThreadShell.make({
    id,
    projectId: project.id,
    title: "A thread",
    provider: "opencode-go",
    modelId: "kimi-k3",
    thinkingLevel: "medium",
    runtimeMode: "full-access",
    branch: Option.none(),
    worktreePath: Option.none(),
    activity: "idle",
    activeRunId: Option.none(),
    latestRunRequestedAt: Option.none(),
    latestRunStartedAt: Option.none(),
    latestRunCompletedAt: Option.none(),
    queueLength: 0,
    lastError: Option.none(),
    lastErrorClass: Option.none(),
    usageLimitResetAt: Option.none(),
    waitingFor: "none",
    pendingRuntimeRequest: Option.none(),
    latestVisibleMessage: Option.none(),
    latestUserMessageAt: Option.none(),
    createdAt: at,
    updatedAt: at,
    archivedAt: Option.none(),
    settledOverride: Option.none(),
    settledAt: Option.none(),
    unsettledAt: Option.none(),
    snoozedUntil: Option.none(),
    snoozedAt: Option.none(),
    pinnedAt: Option.none(),
    pinOrderKey: Option.none(),
    activeOrderKey: Option.none(),
    autoSettleDisabledAt: Option.none(),
    lastVisitedAt: Option.none(),
    ...BARE_ROW_FIELDS,
  });

/** Two providers' models, the first with thinking levels. */
export const catalog: ModelCatalog = {
  models: [
    {
      provider: "opencode-go",
      modelId: "kimi-k3",
      name: "Kimi K3",
      thinkingLevels: ["off", "low", "medium", "high"],
      acceptsImages: true,
      contextWindow: Option.some(256_000),
      available: true,
    },
    {
      provider: "opencode-go",
      modelId: "glm-5",
      name: "GLM 5",
      thinkingLevels: [],
      acceptsImages: false,
      contextWindow: Option.none(),
      available: true,
    },
  ],
  defaults: {
    model: { provider: "opencode-go", modelId: "kimi-k3" },
    thinkingLevel: "medium",
  },
};

/** Skills the `$` and `/` menus list. */
export const skills: ReadonlyArray<SkillSummary> = [
  {
    name: "review",
    description: "Review a change",
    source: "user",
    modelInvocable: true,
  },
  {
    name: "deploy",
    description: "Ship the build",
    source: "project",
    modelInvocable: true,
  },
];

/** A context with the connection live, `project` and the thread row. */
export const contextFor = (target: ComposerTarget): ComposerContext => ({
  target,
  epoch: 1,
  hasClient: true,
  live: true,
  projects: [project],
  thread: ComposerTarget.match(target, {
    None: () => Option.none(),
    Home: () => Option.none(),
    Draft: () => Option.none(),
    Thread: ({ threadId: id }) => Option.some(thread(id)),
    Scratch: ({ threadId: id }) => Option.map(id, (each) => thread(each)),
  }),
  inbox: Option.none(),
  prompts: [],
  defaults: Option.some(catalog.defaults),
});

/**
 * A composer on `target` with the catalog, skills and drafts loaded, its attachments reconciled,
 * and its parent told its draft key.
 */
export const composerOn = (target: ComposerTarget): Model => {
  const { model } = inform(
    {
      ...initial,
      draftsLoaded: true,
      reconciled: true,
      catalog: Option.some(catalog),
      skills: Option.some({ projectId: project.id, list: skills }),
    },
    contextFor(target)
  );

  return {
    ...model,
    reportedDraftKey: draftKey(model),
    reportedDrafts: Option.some(reportedDraftsOf(model)),
  };
};

/** The attachments component's Model once its saved attachments have loaded, with none. */
export const loadedAttachments: Attachments.Model = {
  ...Attachments.initial,
  loaded: true,
};

/** The props a parent passes for the composer `model` holds: its context, nothing else yet. */
export const composerProps = (model: Model): ComposerProps =>
  propsFor(model.context);

/**
 * What the composer's update does with `message` on `model`, with the props `model` stands for and
 * `attachments` as the attachments component's value.
 */
export const stepOn = (
  model: Model,
  message: Message,
  attachments: Attachments.Model = loadedAttachments
): ComposerStep =>
  update(model, { props: composerProps(model), attachments }, message);

/** `model` after each of `messages` in turn. */
export const afterAll = (
  model: Model,
  messages: ReadonlyArray<Message>,
  attachments: Attachments.Model = loadedAttachments
): Model => {
  let current = model;

  for (const message of messages) {
    current = stepOn(current, message, attachments).model;
  }

  return current;
};

/** The steps both a scene and a story take: what starting the composer needs answered. */
interface StartSteps<S> {
  shared(owner: typeof AttachmentsComponent, value: Attachments.Model): S;
  resolve(
    target: typeof DetectPlatform | typeof LoadDrafts | typeof LoadSettings,
    result: Message
  ): S;
  emitted(...events: ReadonlyArray<ComposerEvents>): S;
}

/**
 * A composer started with no target, its start-up reads answered with nothing (this device is not
 * a Mac, no drafts, the default settings) and `attachments` given as the attachments component's
 * value.
 */
const started = <S extends StartSteps<S>>(
  cursor: S,
  attachments: Attachments.Model
): S =>
  cursor
    .shared(AttachmentsComponent, attachments)
    .resolve(DetectPlatform, Message.DetectedPlatform({ isMac: false }))
    .resolve(
      LoadDrafts,
      Message.LoadedDrafts({ drafts: {}, tell: false, read: Option.none() })
    )
    .emitted(
      ComposerEvents.ReportedDrafts({
        projectId: Option.none(),
        retryDraftIds: [],
      })
    )
    .resolve(
      LoadSettings,
      Message.LoadedSettings({ settings: defaultSettings })
    );

/**
 * `model` with its parent already told of its drafts (`ReportedDrafts`), as a composer that has run
 * a while would be, so a scene or story given it reports only what its own steps change.
 */
const toldOf = (model: Model): Model =>
  model.draftsLoaded
    ? { ...model, reportedDrafts: Option.some(reportedDraftsOf(model)) }
    : model;

/** A scene of the composer. */
export type ComposerScene = HtmlScene.Steps<typeof ComposerNoDeps>;

/**
 * Runs `steps` on a scene of the composer at `model`, with the props it stands for and
 * `attachments` as the attachments component's value. Its Mounts are new work the steps
 * acknowledge first (`mountsRunning`). Anything left pending or unacknowledged when the steps end fails
 * the test.
 */
export const composerScene = (
  model: Model,
  steps: (scene: ComposerScene) => void,
  attachments: Attachments.Model = loadedAttachments
): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const scene = yield* HtmlScene.make(
          ComposerNoDeps,
          propsFor(emptyContext)
        );

        steps(
          started(scene, attachments)
            .given(toldOf(model))
            .props(composerProps(model))
        );
      })
    )
  );
};

/** A story of the composer. */
export type ComposerStory = Story.Steps<typeof ComposerNoDeps>;

/**
 * Runs `steps` on a story of the composer at `model`, with the props it stands for and
 * `attachments` as the attachments component's value. Anything left pending or unacknowledged when
 * the steps end fails the test.
 */
export const composerStory = (
  model: Model,
  steps: (story: ComposerStory) => void,
  attachments: Attachments.Model = loadedAttachments
): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const story = yield* Story.make(ComposerNoDeps, propsFor(emptyContext));

        steps(
          started(story, attachments)
            .props(composerProps(model))
            .given(toldOf(model))
        );
      })
    )
  );
};

/**
 * Acknowledges the Mounts of the composer's box as running, as the browser runs them: the editor's,
 * the footer's measuring and the form's paste handling, and on the hero its drawer's room.
 */
export const mountsRunning = (
  scene: ComposerScene,
  hero = false
): ComposerScene => {
  const box = scene
    .expectMount(ComposerInput())
    .expectMount(MeasureFooter())
    .expectMount(AttachmentPaste());

  return hero ? box.expectMount(KeepDrawerRoom()) : box;
};
