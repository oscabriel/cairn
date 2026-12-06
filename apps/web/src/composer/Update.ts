import { resolveComposerDispatchMode } from "@cairn/client-logic/ComposerLogic";
import type {
  FollowUpBehavior,
  SendShortcut,
} from "@cairn/client-logic/ComposerLogic";
import { stepComposerPromptHistory } from "@cairn/client-logic/ComposerPromptHistory";
import {
  ComposerSubmission,
  submitComposerDraft,
} from "@cairn/client-logic/ComposerSubmission";
import {
  detectComposerTrigger,
  replaceTextRange,
} from "@cairn/client-logic/ComposerTrigger";
import { resolveRestingComposerControlsLayout } from "@cairn/client-logic/FooterLayout";
import type { AttachmentRef } from "@cairn/protocol/Attachments";
import type { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import type { ThreadLaunchInput } from "@cairn/protocol/Launch";
import { Array, Equal, Option, Predicate, Record } from "effect";
import type { Schema } from "effect";
import { UiStruct } from "effect/ui";
import type { Command, Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";

import {
  Events as AttachmentsEvents,
  Message as AttachmentsMessage,
} from "../attachments/Message.ts";
import * as Attachments from "../attachments/Model.ts";
import * as Tray from "../attachments/Update.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import { laterRead } from "../storage/TabChanges.ts";
import {
  ConfigureThread,
  DetectPlatform,
  EnsureScratch,
  FetchBranches,
  FetchModels,
  FetchSkills,
  LoadDrafts,
  LoadSettings,
  MintHomeDraft,
  MoveHeroToDraftUrl,
  OpenProjectThread,
  PrepareLaunch,
  PrepareSend,
  SaveDrafts,
  SaveSettings,
  SearchEntries,
  StopThread,
  WithdrawQueued,
} from "./Command.ts";
import type { ComposerCommands } from "./Command.ts";
import {
  activeDraft,
  draftKey,
  draftProject,
  draftProjectThread,
  draftThreadId,
  isDraftTarget,
  isScratchTarget,
  modifyActiveDraft,
  SCRATCH_DRAFT_KEY,
  rebaseDrafts,
  runtimeModeOf,
  shownNotice,
  targetProject,
} from "./Drafts.ts";
import { focusEditor, SetEditorValue } from "./Editor.ts";
import { ComposerEvents, Message } from "./Message.ts";
import type { SubmitIntent } from "./Message.ts";
import {
  ComposerRequest,
  ComposerTarget,
  emptyDraft,
  initial,
  lastSeq,
  Popover,
} from "./Model.ts";
import type { ComposerContext, ComposerProps, Draft, Model } from "./Model.ts";
import {
  clampThinking,
  findListing,
  resolvedModel,
  resolvedThinking,
} from "./Models.ts";
import { MenuAction, menuContents, menuSearchKey } from "./TriggerMenu.ts";

export type ComposerCommand = Command.Command<
  Message | Component.Noop,
  ComposerCommands
>;

export type ToAttachments = Extract<
  AttachmentsMessage,
  {
    readonly _tag:
      | "PastedFiles"
      | "PastedText"
      | "DroppedFiles"
      | "PickedFiles"
      | "RequestedSend"
      | "RestoredAttachments"
      | "LetGoSend"
      | "SentDraft";
  }
>;

export interface ComposerStep {
  readonly model: Model;
  readonly commands: ReadonlyArray<ComposerCommand>;
  readonly events: ReadonlyArray<ComposerEvents>;
  readonly toAttachments: ReadonlyArray<ToAttachments>;
}

interface Out {
  readonly model: Model;
  readonly commands?: ReadonlyArray<ComposerCommand> | undefined;
  readonly events?: ReadonlyArray<ComposerEvents> | undefined;
  readonly toAttachments?: ReadonlyArray<ToAttachments> | undefined;
}

const settled = (out: Out): ComposerStep => ({
  model: out.model,
  commands: out.commands ?? [],
  events: out.events ?? [],
  toAttachments: out.toAttachments ?? [],
});

const andThen = (first: Out, second: Out): Out => {
  const before = settled(first);
  const after = settled(second);

  return {
    model: after.model,
    commands: [...before.commands, ...after.commands],
    events: [...before.events, ...after.events],
    toAttachments: [...before.toAttachments, ...after.toAttachments],
  };
};

export interface UpdateInputs {
  readonly props: ComposerProps;
  readonly attachments: Attachments.Model;
}

const keep = (model: Model): Out => ({ model });

export const pickDraftProject = (
  model: Model,
  draftId: string,
  projectId: ProjectId
): Model =>
  UiStruct.evolve(model, {
    drafts: (drafts) => {
      const key = `draft:${draftId}`;

      const current = Option.getOrElse(
        Record.get(drafts, key),
        () => emptyDraft
      );

      const isEmptyDraft =
        current.text.length === 0 && current.attachments.length === 0;

      return Record.set(drafts, key, {
        ...current,
        projectId: Option.some(projectId),
        model: isEmptyDraft ? Option.none() : current.model,
        baseBranch: Option.none(),
      });
    },
    draftsVersion: (version) => version + 1,
  });

export const carryIntoDraft = (
  model: Model,
  threadId: string,
  text: string
): Model =>
  text.trim() === ""
    ? model
    : UiStruct.evolve(model, {
        drafts: (drafts) => {
          const key = `thread:${threadId}`;

          const current = Option.getOrElse(
            Record.get(drafts, key),
            () => emptyDraft
          );

          return Record.set(drafts, key, {
            ...current,
            text:
              current.text.trim() === "" ? text : `${current.text}\n\n${text}`,
          });
        },
        draftsVersion: (version) => version + 1,
      });

const restoreDraft = (
  model: Model,
  key: string,
  sent: Draft,
  attachments: ReadonlyArray<AttachmentRef>
): Out => {
  const ids = attachments.map(({ id }) => id);

  return {
    model: UiStruct.evolve(model, {
      drafts: (drafts) =>
        Record.set(
          drafts,
          key,
          Option.match(Record.get(drafts, key), {
            onNone: () => ({ ...sent, attachments: ids }),
            onSome: (current) => ({
              ...current,
              text:
                current.text.trim() === ""
                  ? sent.text
                  : `${current.text}\n\n${sent.text}`,
              attachments: [
                ...current.attachments,
                ...Array.filter(ids, (id) => !current.attachments.includes(id)),
              ],
            }),
          })
        ),
      draftsVersion: (version) => version + 1,
    }),
    toAttachments: [
      AttachmentsMessage.RestoredAttachments({
        draftKey: key,
        refs: attachments,
      }),
    ],
  };
};

export const retryDraftId = (threadId: string): string => `retry-${threadId}`;

const envOf = (
  workspace: ThreadLaunchInput["workspace"]
): Pick<Draft, "envMode" | "baseBranch"> =>
  Predicate.isTagged(workspace, "Worktree")
    ? {
        envMode: "worktree",
        baseBranch:
          workspace.baseRef === "HEAD"
            ? Option.none()
            : Option.some(workspace.baseRef),
      }
    : { envMode: "local", baseBranch: Option.none() };

export const restoreTurn = (
  model: Model,
  item: OutboxItem,
  attachments: ReadonlyArray<AttachmentRef>
): Out =>
  OutboxItem.match(item, {
    Send: ({ input }) =>
      restoreDraft(
        model,
        `thread:${input.threadId}`,
        {
          ...emptyDraft,
          text: input.input.text,
          attachments: input.input.attachments,
        },
        attachments
      ),
    Launch: ({ input }) =>
      restoreDraft(
        model,
        `draft:${retryDraftId(input.threadId)}`,
        {
          ...emptyDraft,
          ...envOf(input.workspace),
          text: input.initialMessage.text,
          attachments: input.initialMessage.attachments,
          model: Option.some(input.model),
          thinking: Option.some(input.thinkingLevel),
          runtimeMode: input.runtimeMode,
          projectId: Option.some(input.projectId),
        },
        attachments
      ),
    Dispatch: () => ({ model }),
  });

export const restoreScratchTurn = (
  model: Model,
  item: OutboxItem,
  attachments: ReadonlyArray<AttachmentRef>
): Out =>
  OutboxItem.match(item, {
    Send: ({ input }) =>
      restoreDraft(
        model,
        SCRATCH_DRAFT_KEY,
        {
          ...emptyDraft,
          text: input.input.text,
          attachments: input.input.attachments,
        },
        attachments
      ),
    Launch: ({ input }) =>
      restoreDraft(
        model,
        SCRATCH_DRAFT_KEY,
        {
          ...emptyDraft,
          text: input.initialMessage.text,
          attachments: input.initialMessage.attachments,
          model: Option.some(input.model),
          thinking: Option.some(input.thinkingLevel),
          runtimeMode: input.runtimeMode,
        },
        attachments
      ),
    Dispatch: () => ({ model }),
  });

export const isThreadRunning = (model: Model): boolean =>
  Option.exists(
    model.context.thread,
    (thread) =>
      thread.activity === "preparing" ||
      thread.activity === "running" ||
      thread.activity === "waiting"
  );

const sameTarget = (left: ComposerTarget, right: ComposerTarget): boolean =>
  Equal.equals(left, right);

const samePrompts = (
  left: ComposerContext["prompts"],
  right: ComposerContext["prompts"]
): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index];

      return (
        other !== undefined &&
        entry.id === other.id &&
        entry.prompt === other.prompt
      );
    }));

export const contextChanged = (
  model: Model,
  next: ComposerContext
): boolean => {
  const current = model.context;

  return (
    !sameTarget(current.target, next.target) ||
    current.epoch !== next.epoch ||
    current.hasClient !== next.hasClient ||
    current.live !== next.live ||
    current.projects !== next.projects ||
    !Option.makeEquivalence<object>((left, right) => left === right)(
      current.thread,
      next.thread
    ) ||
    !Option.makeEquivalence<Schema.Json>((left, right) => left === right)(
      current.inbox,
      next.inbox
    ) ||
    !samePrompts(current.prompts, next.prompts) ||
    !Equal.equals(current.defaults, next.defaults)
  );
};

const resetTransient = (model: Model, left: Option.Option<string>): Model =>
  UiStruct.evolve(model, {
    triggerMenu: () => Option.none(),
    dismissedTrigger: () => Option.none(),
    popover: () => Option.none(),
    history: () => Option.none(),
    notice: (notice) =>
      Option.filter(
        notice,
        ({ draftKey: key }) =>
          Option.isSome(key) && !Option.contains(left, key.value)
      ),
  });

const moveHeroToDraftUrl = (model: Model) =>
  Predicate.isTagged(model.context.target, "Home")
    ? Option.match(model.homeDraftId, {
        onNone: () => [],
        onSome: (draftId): ReadonlyArray<ComposerCommand> => [
          MoveHeroToDraftUrl.make({ draftId }),
        ],
      })
    : [];

const drawsEditor = (target: ComposerTarget): boolean =>
  ComposerTarget.match(target, {
    None: () => false,
    Home: () => true,
    Draft: () => true,
    Thread: () => true,
    Scratch: () => false,
  });

export const inform = (model: Model, context: ComposerContext): Out => {
  const retargeted = !sameTarget(model.context.target, context.target);
  const wasScratch = Predicate.isTagged(model.context.target, "Scratch");
  const isScratch = Predicate.isTagged(context.target, "Scratch");

  const refocusAfterScratch =
    isScratch && !wasScratch
      ? model.focused
      : isScratch && model.refocusAfterScratch;

  const informed = UiStruct.evolve(model, {
    context: () => context,
    refocusAfterScratch: () => refocusAfterScratch,
  });

  const next = retargeted
    ? resetTransient(informed, draftKey(model))
    : informed;

  const end = activeDraft(next).text.length;

  const focusScratch = !wasScratch && isScratch;

  const refocus =
    wasScratch &&
    !isScratch &&
    model.refocusAfterScratch &&
    drawsEditor(context.target);

  const moved = retargeted ? moveHeroToDraftUrl(next) : [];

  let commands: Array<ComposerCommand> = [...moved];

  if (focusScratch) {
    commands = [...moved, focusEditor()];
  } else if (refocus) {
    commands = [
      ...moved,
      HtmlCommand.waitForPaint(() => Message.PaintedAfterScratch()),
    ];
  }

  return {
    model: retargeted
      ? UiStruct.evolve(next, { selection: () => ({ start: end, end }) })
      : next,
    commands,
  };
};

export const init = (props: ComposerProps): ComposerStep => {
  const informed = inform(
    {
      ...initial,
      handledAttachmentEvent: lastSeq(props.attachmentEvents),
      handledRequest: lastSeq(props.requests),
    },
    props.context
  );

  return settle(
    settled(
      andThen(
        {
          model: informed.model,
          commands: [
            DetectPlatform.make(),
            LoadDrafts.make(),
            LoadSettings.make(),
          ],
        },
        informed
      )
    ),
    Attachments.initial
  );
};

const setText = (model: Model, text: string): Model =>
  modifyActiveDraft(model, (draft) => ({ ...draft, text }));

const refreshTriggerMenu = (model: Model): Out => {
  const { text } = activeDraft(model);

  const trigger = Option.filter(
    detectComposerTrigger(text, model.selection.end),
    (candidate) =>
      !Option.contains(
        model.dismissedTrigger,
        `${candidate.kind}:${candidate.rangeStart}`
      )
  );

  if (Option.isNone(trigger)) {
    return {
      model: UiStruct.evolve(model, {
        triggerMenu: () => Option.none(),
        dismissedTrigger: (dismissed) =>
          Option.isSome(detectComposerTrigger(text, model.selection.end))
            ? dismissed
            : Option.none(),
      }),
    };
  }

  const current = trigger.value;

  const menu = Option.match(model.triggerMenu, {
    onNone: () => ({
      trigger: current,
      highlighted: Option.none(),
      highlightedKey: Option.none(),
    }),
    onSome: (open) => ({ ...open, trigger: current }),
  });

  const withMenu = UiStruct.evolve(model, {
    triggerMenu: () => Option.some(menu),
  });

  if (current.kind !== "path") {
    return { model: withMenu };
  }

  const query = current.query.trim();
  const project = targetProject(withMenu);

  const answered =
    withMenu.pathSearch.query === query &&
    Option.isNone(withMenu.pathSearch.pending) &&
    Option.isNone(withMenu.pathSearch.error) &&
    Option.exists(project, (candidate) =>
      Option.contains(withMenu.pathSearch.projectId, candidate.id)
    );

  return answered ||
    Option.isNone(project) ||
    Option.contains(withMenu.pathSearch.pending, query)
    ? { model: withMenu }
    : {
        model: UiStruct.evolve(withMenu, {
          pathSearch: (search) =>
            UiStruct.evolve(search, {
              projectId: () => Option.map(project, ({ id }) => id),
              pending: () => Option.some(query),
            }),
        }),
      };
};

const SKILL_REFERENCE = /(?:^|\s)(?:\$|\/skill:)(?<name>[A-Za-z0-9][\w.-]*)/gu;

const skillRefs = (model: Model, text: string): ReadonlyArray<string> => {
  const known: ReadonlyArray<string> = Option.match(model.skills, {
    onNone: () => [],
    onSome: (skills) => skills.list.map(({ name }) => name),
  });

  const named = Array.getSomes(
    [...text.matchAll(SKILL_REFERENCE)].map((match) =>
      Option.fromUndefinedOr(match.groups?.name)
    )
  );

  return Array.dedupe(
    Array.filter(named, (name) => known.includes(name))
  ).slice(0, 20);
};

const clearSentDraft = (model: Model): Model =>
  UiStruct.evolve(
    modifyActiveDraft(model, (draft) => ({
      ...draft,
      text: "",
      attachments: [],
    })),
    {
      selection: () => ({ start: 0, end: 0 }),
      triggerMenu: () => Option.none(),
      history: () => Option.none(),
      notice: () => Option.none(),
    }
  );

const notice = (model: Model, text: string): Out => ({
  model: UiStruct.evolve(model, {
    notice: () => Option.some({ draftKey: draftKey(model), text }),
  }),
});

const dispatchTurn = (
  model: Model,
  tray: Attachments.Model,
  intent: SubmitIntent,
  text: string
): Out => {
  const draft = activeDraft(model);

  const attachments = Option.match(draftKey(model), {
    onNone: () => [],
    onSome: (key) => Tray.readyRefs(tray, key),
  });

  const content = {
    text,
    attachments: Option.match(draftKey(model), {
      onNone: () => draft.attachments,
      onSome: (key) => Tray.readyIds(tray, key),
    }),
    skillRefs: skillRefs(model, text),
  };

  if (!isDraftTarget(model)) {
    return Option.match(
      Option.map(model.context.thread, (thread) => thread.id),
      {
        onNone: () =>
          notice(
            model,
            "This thread is still loading. Send again in a moment."
          ),
        onSome: (threadId) => {
          const mode = resolveComposerDispatchMode(
            isThreadRunning(model),
            intent === "alternate",
            model.settings.followUpBehavior
          );

          return {
            model: clearSentDraft(model),
            commands: [
              PrepareSend.make({
                threadId,
                whenBusy: mode === "steer" ? "steer" : "followUp",
                content,
                attachments,
                draftKey: Option.getOrElse(draftKey(model), () => ""),
              }),
            ],
          };
        },
      }
    );
  }

  if (isScratchTarget(model) && Record.has(model.sending, SCRATCH_DRAFT_KEY)) {
    return notice(
      model,
      "The scratch thread is still starting. Send again in a moment."
    );
  }

  return Option.match(
    Option.all([resolvedModel(model), resolvedThinking(model)]),
    {
      onNone: () =>
        notice(model, "The models are still loading. Send again in a moment."),
      onSome: ([chosen, thinkingLevel]) => {
        const project = draftProject(model);
        const stay = intent === "background" || isScratchTarget(model);
        const launched = clearSentDraft(model);

        return {
          model: UiStruct.evolve(launched, {
            drafts: (drafts) =>
              Option.match(draftKey(model), {
                onNone: () => drafts,
                onSome: (key) => Record.remove(drafts, key),
              }),
            homeDraftId: (id) =>
              Predicate.isTagged(model.context.target, "Home") ||
              Option.exists(id, (home) =>
                Option.contains(draftThreadId(model), home)
              )
                ? Option.none()
                : id,
          }),
          commands: [
            PrepareLaunch.make({
              draftId: draftThreadId(model),
              projectId: Option.map(project, ({ id }) => id),
              model: chosen,
              thinkingLevel,
              runtimeMode: runtimeModeOf(model),
              envMode: draft.envMode,
              baseBranch: draft.baseBranch,
              currentBranch: Option.flatMap(
                model.branches,
                ({ result }) => result.current
              ),
              content,
              stay,
              draftKey: Option.getOrElse(draftKey(model), () => ""),
              draft,
              attachments,
            }),
          ],
        };
      },
    }
  );
};

const saveDraftsCommand = (model: Model) =>
  SaveDrafts.make({
    version: model.draftsVersion,
    base: model.storedDrafts,
    read: model.storedDraftsRead,
    drafts: { ...model.sending, ...model.drafts },
  });

const syncDrafts = (
  model: Model,
  written: Model["drafts"],
  stored: Model["drafts"],
  read: Model["storedDraftsRead"]
): Model =>
  UiStruct.evolve(model, {
    storedDrafts: () => stored,
    storedDraftsRead: (last) => laterRead(read, last),
    drafts: (drafts) => rebaseDrafts(written, drafts, stored),
  });

export const reconcileAttachments = (
  model: Model,
  tray: Attachments.Model
): Model => {
  const dropUnready = (drafts: Model["drafts"]): Model["drafts"] =>
    Record.map(drafts, (draft, key) => {
      const ready = Tray.readyIds(tray, key);

      return Array.every(draft.attachments, (id) => ready.includes(id))
        ? draft
        : {
            ...draft,
            attachments: Array.filter(draft.attachments, (id) =>
              ready.includes(id)
            ),
          };
    });

  return UiStruct.evolve(model, {
    drafts: dropUnready,
    storedDrafts: dropUnready,
    reconciled: () => true,
  });
};

const changeDraftAttachments = (
  model: Model,
  key: string,
  change: (ids: Draft["attachments"]) => Draft["attachments"]
): Model =>
  UiStruct.evolve(model, {
    drafts: (drafts) => {
      const current = Option.getOrElse(
        Record.get(drafts, key),
        () => emptyDraft
      );

      return Record.set(drafts, key, {
        ...current,
        attachments: change(current.attachments),
      });
    },
    draftsVersion: (version) => version + 1,
  });

const receiveAttachmentEvent = (
  model: Model,
  tray: Attachments.Model,
  event: AttachmentsEvents
): Out =>
  AttachmentsEvents.match(event, {
    Attached: ({ attachmentId, draftKey: key }) =>
      keep(
        changeDraftAttachments(model, key, (ids) =>
          ids.includes(attachmentId) ? ids : [...ids, attachmentId]
        )
      ),
    Detached: ({ attachmentId, draftKey: key }) =>
      keep(
        changeDraftAttachments(model, key, (ids) =>
          Array.filter(ids, (id) => id !== attachmentId)
        )
      ),
    ReadyToSend: ({ draftKey: key, intent }) =>
      Option.contains(draftKey(model), key)
        ? submit(model, tray, intent)
        : {
            model,
            toAttachments: [AttachmentsMessage.LetGoSend({ draftKey: key })],
          },
  });

const openProjectThread = (
  model: Model,
  tray: Attachments.Model,
  threadId: ThreadId
): Out => {
  const from = Option.getOrElse(draftKey(model), () => "");
  const to = `thread:${threadId}`;
  const draft = activeDraft(model);
  const refs = Tray.readyRefs(tray, from);

  const title = Option.match(draftProject(model), {
    onNone: () => "This project",
    onSome: (project) => project.title,
  });

  const left = UiStruct.evolve(clearSentDraft(model), {
    drafts: (drafts) => Record.remove(drafts, from),
    homeDraftId: (id) =>
      Predicate.isTagged(model.context.target, "Home") ||
      Option.exists(id, (home) => Option.contains(draftThreadId(model), home))
        ? Option.none()
        : id,
  });

  const moved = restoreDraft(
    left,
    to,
    { ...emptyDraft, text: draft.text },
    refs
  );

  const told = UiStruct.evolve(moved.model, {
    notice: () =>
      Option.some({
        draftKey: Option.some(to),
        text: `Not sent yet: ${title} already has a project thread, so your message moved here. Send it to go on here, or use Refresh in the header to start a new project thread.`,
      }),
  });

  return {
    model: told,
    commands: [saveDraftsCommand(told), OpenProjectThread.make({ threadId })],
    toAttachments: [
      AttachmentsMessage.SentDraft({ draftKey: from }),
      ...settled(moved).toAttachments,
    ],
  };
};

const dispatch = (
  model: Model,
  tray: Attachments.Model,
  intent: SubmitIntent,
  text: string
): Out => {
  const opened = draftProjectThread(model);

  if (Option.isSome(opened)) {
    return openProjectThread(model, tray, opened.value);
  }

  const key = draftKey(model);
  const sent = dispatchTurn(model, tray, intent, text);

  return Option.match(
    Option.filter(key, () => (sent.commands ?? []).length > 0),
    {
      onNone: () => sent,
      onSome: (sentKey) => ({
        ...sent,
        model: UiStruct.evolve(sent.model, {
          sending: (sending) =>
            Record.set(sending, sentKey, activeDraft(model)),
        }),
        toAttachments: [AttachmentsMessage.SentDraft({ draftKey: sentKey })],
      }),
    }
  );
};

const submit = (
  model: Model,
  tray: Attachments.Model,
  intent: SubmitIntent
): Out => {
  const draft = activeDraft(model);
  const key = draftKey(model);

  const submission = submitComposerDraft(
    draft.text,
    "turn",
    Option.exists(key, (current) => Tray.hasAttachments(tray, current))
  );

  return ComposerSubmission.match(submission, {
    Empty: () => keep(model),
    Refuse: ({ message }) => notice(model, message),
    Dispatch: ({ text }) =>
      Option.match(
        Option.filter(key, (current) => Tray.mustWait(tray, current)),
        {
          onNone: () => dispatch(model, tray, intent, text),
          onSome: (current) => ({
            model,
            toAttachments: [
              AttachmentsMessage.RequestedSend({ draftKey: current, intent }),
            ],
          }),
        }
      ),
  });
};

const chooseModel = (
  model: Model,
  chosen: { readonly provider: string; readonly modelId: string }
): Out => {
  const closed = UiStruct.evolve(model, { popover: () => Option.none() });

  if (isDraftTarget(model)) {
    const levels = Option.match(findListing(model, chosen), {
      onNone: () => [],
      onSome: (listing) => listing.thinkingLevels,
    });

    return {
      model: modifyActiveDraft(closed, (draft) => ({
        ...draft,
        model: Option.some(chosen),
        thinking: Option.map(draft.thinking, (level) =>
          clampThinking(level, levels)
        ),
      })),
    };
  }

  return Option.match(model.context.thread, {
    onNone: () => ({ model: closed }),
    onSome: (thread) => ({
      model: closed,
      commands: [
        ConfigureThread.make({
          threadId: thread.id,
          model: Option.some(chosen),
          thinkingLevel: Option.none(),
          draftKey: draftKey(model),
        }),
      ],
    }),
  });
};

const pickMenuItem = (model: Model, id: string): Out =>
  Option.match(
    Option.flatMap(menuContents(model), (contents) =>
      Option.map(
        Array.findFirst(contents.items, (item) => item.id === id),
        (item) => [contents.trigger, item] as const
      )
    ),
    {
      onNone: () => keep(model),
      onSome: ([trigger, item]) => {
        const { text } = activeDraft(model);

        const replace = (replacement: string) =>
          replaceTextRange(
            text,
            trigger.rangeStart,
            trigger.rangeEnd,
            replacement
          );

        return MenuAction.match(item.action, {
          Insert: ({ text: inserted }) => {
            const next = replace(inserted);

            return {
              model: UiStruct.evolve(setText(model, next.text), {
                selection: () => ({ start: next.cursor, end: next.cursor }),
                triggerMenu: () => Option.none(),
              }),
              commands: [
                SetEditorValue.make({ value: next.text, cursor: next.cursor }),
              ],
            };
          },
          OpenModels: () => {
            const next = replace("/model ");

            const opened = UiStruct.evolve(setText(model, next.text), {
              selection: () => ({ start: next.cursor, end: next.cursor }),
            });

            return {
              ...refreshTriggerMenu(opened),
              commands: [
                SetEditorValue.make({ value: next.text, cursor: next.cursor }),
              ],
            };
          },
          ChooseModel: ({ model: chosen }) => {
            const next = replace("");

            const cleared = UiStruct.evolve(setText(model, next.text), {
              selection: () => ({ start: next.cursor, end: next.cursor }),
              triggerMenu: () => Option.none(),
            });

            const changed = chooseModel(cleared, chosen);
            const changedCommands = changed.commands ?? [];

            return {
              model: changed.model,
              commands: [
                ...changedCommands,
                SetEditorValue.make({ value: next.text, cursor: next.cursor }),
              ],
            };
          },
        });
      },
    }
  );

const moveHighlight = (model: Model, delta: number): Out =>
  Option.match(menuContents(model), {
    onNone: () => keep(model),
    onSome: (contents) => {
      const ids = contents.items.map((item) => item.id);

      if (ids.length === 0) {
        return keep(model);
      }

      const index = Option.match(contents.activeId, {
        onNone: () => -1,
        onSome: (id) => ids.indexOf(id),
      });

      const next =
        ids[(index + delta + ids.length) % ids.length] ?? ids[0] ?? "";

      return {
        model: UiStruct.evolve(model, {
          triggerMenu: (menu) =>
            Option.map(menu, (open) => ({
              ...open,
              highlighted: Option.some(next),
              highlightedKey: Option.some(menuSearchKey(open.trigger)),
            })),
        }),
      };
    },
  });

const menuKey = (model: Model, key: string): Out => {
  switch (key) {
    case "ArrowDown": {
      return moveHighlight(model, 1);
    }

    case "ArrowUp": {
      return moveHighlight(model, -1);
    }

    case "Escape": {
      return {
        model: UiStruct.evolve(model, {
          dismissedTrigger: () =>
            Option.map(
              model.triggerMenu,
              ({ trigger }) => `${trigger.kind}:${trigger.rangeStart}`
            ),
          triggerMenu: () => Option.none(),
        }),
      };
    }

    default: {
      return Option.match(
        Option.flatMap(menuContents(model), (contents) => contents.activeId),
        {
          onNone: () => keep(model),
          onSome: (id) => pickMenuItem(model, id),
        }
      );
    }
  }
};

const recallHistory = (
  model: Model,
  direction: "backward" | "forward"
): Out => {
  if (Option.isSome(model.triggerMenu)) {
    return keep(model);
  }

  return Option.match(
    stepComposerPromptHistory(
      direction,
      model.context.prompts,
      model.history,
      activeDraft(model).text
    ),
    {
      onNone: () => keep(model),
      onSome: (step) => ({
        model: UiStruct.evolve(setText(model, step.prompt), {
          history: () => step.position,
          selection: () => ({
            start: step.prompt.length,
            end: step.prompt.length,
          }),
        }),
        commands: [
          SetEditorValue.make({
            value: step.prompt,
            cursor: step.prompt.length,
          }),
        ],
      }),
    }
  );
};

const popoverHides = (model: Model, popover: Popover): boolean => {
  const { hiddenCount } = model.footer.layout;

  return Popover.match(popover, {
    ModelPicker: () => !model.footer.layout.visible,
    Thinking: () => hiddenCount >= 2,
    RuntimeMode: () => !model.footer.layout.visible,
    Overflow: () => hiddenCount === 0,
    Project: () => false,
    EnvMode: () => false,
    Branch: () => false,
  });
};

const updatePopover = (
  model: Model,
  change: (popover: Popover) => Popover
): Out => ({
  model: UiStruct.evolve(model, {
    popover: (popover) => Option.map(popover, change),
  }),
});

const withQuery = (popover: Popover, query: string): Popover =>
  Popover.match(popover, {
    ModelPicker: ({ provider }) =>
      Popover.ModelPicker({ query, highlighted: Option.none(), provider }),
    Project: () => Popover.Project({ query, highlighted: Option.none() }),
    Branch: () => Popover.Branch({ query }),
    Thinking: () => popover,
    RuntimeMode: () => popover,
    Overflow: () => popover,
    EnvMode: () => popover,
  });

const withHighlight = (popover: Popover, id: string): Popover =>
  Popover.match(popover, {
    ModelPicker: ({ query, provider }) =>
      Popover.ModelPicker({ query, highlighted: Option.some(id), provider }),
    Project: ({ query }) =>
      Popover.Project({ query, highlighted: Option.some(id) }),
    Branch: () => popover,
    Thinking: () => popover,
    RuntimeMode: () => popover,
    Overflow: () => popover,
    EnvMode: () => popover,
  });

const isHighlighted = (popover: Popover, id: string): boolean =>
  Popover.match(popover, {
    ModelPicker: ({ highlighted }) => Option.contains(highlighted, id),
    Project: ({ highlighted }) => Option.contains(highlighted, id),
    Branch: () => true,
    Thinking: () => true,
    RuntimeMode: () => true,
    Overflow: () => true,
    EnvMode: () => true,
  });

const closePopover = (model: Model): Model =>
  UiStruct.evolve(model, { popover: () => Option.none() });

const changeDraft = (
  model: Model,
  change: Parameters<typeof modifyActiveDraft>[1]
): Out => ({
  model: closePopover(modifyActiveDraft(model, change)),
});

const saveSettingsStep = (model: Model): Out => ({
  model,
  commands: [SaveSettings.make({ settings: model.settings })],
});

const answersPathSearch = (
  model: Model,
  projectId: ProjectId,
  query: string
): boolean =>
  Option.contains(model.pathSearch.pending, query) &&
  Option.exists(targetProject(model), (project) => project.id === projectId);

const step = (model: Model, inputs: UpdateInputs, message: Message): Out =>
  Message.match(message, {
    ChangedDraft: ({ value }) => ({
      model: UiStruct.evolve(setText(model, value), {
        notice: (current) =>
          Option.isSome(shownNotice(model)) ? Option.none() : current,
      }),
      events: [ComposerEvents.Typed()],
    }),
    ChangedSelection: ({ end, start }) =>
      refreshTriggerMenu(
        UiStruct.evolve(model, { selection: () => ({ start, end }) })
      ),
    FocusedEditor: () => ({
      model: UiStruct.evolve(model, { focused: () => true }),
      events: [ComposerEvents.Focused()],
    }),
    BlurredEditor: () => ({
      model: UiStruct.evolve(model, { focused: () => false }),
      events: [ComposerEvents.Blurred()],
    }),
    PressedSubmitKey: ({ intent }) => submit(model, inputs.attachments, intent),
    PressedMenuKey: ({ key }) => menuKey(model, key),
    PressedHistoryKey: ({ direction }) => recallHistory(model, direction),
    TypedOutsideEditor: ({ text }) => {
      const next = `${activeDraft(model).text}${text}`;

      return {
        model: UiStruct.evolve(setText(model, next), {
          selection: () => ({ start: next.length, end: next.length }),
        }),
        commands: [SetEditorValue.make({ value: next, cursor: next.length })],
        events: [ComposerEvents.Typed()],
      };
    },
    ClickedSend: ({ alternate }) =>
      submit(model, inputs.attachments, alternate ? "alternate" : "foreground"),
    ClickedStop: ({ clearQueue }) =>
      Option.match(model.context.thread, {
        onNone: () => keep(model),
        onSome: (thread) => ({
          model,
          commands: [
            StopThread.make({
              threadId: thread.id,
              clearQueue,
              draftKey: draftKey(model),
            }),
          ],
        }),
      }),
    ClickedWithdraw: ({ submissionId }) =>
      Option.match(model.context.thread, {
        onNone: () => keep(model),
        onSome: (thread) => ({
          model,
          commands: [
            WithdrawQueued.make({
              threadId: thread.id,
              submissionId,
              draftKey: draftKey(model),
            }),
          ],
        }),
      }),

    HighlightedMenuItem: ({ id }) =>
      Option.exists(
        model.triggerMenu,
        (open) =>
          Option.contains(open.highlighted, id) &&
          Option.contains(open.highlightedKey, menuSearchKey(open.trigger))
      )
        ? keep(model)
        : {
            model: UiStruct.evolve(model, {
              triggerMenu: (menu) =>
                Option.map(menu, (open) => ({
                  ...open,
                  highlighted: Option.some(id),
                  highlightedKey: Option.some(menuSearchKey(open.trigger)),
                })),
            }),
          },
    PickedMenuItem: ({ id }) => pickMenuItem(model, id),

    OpenedPopover: ({ popover }) => {
      const isOpen = Option.exists(
        model.popover,
        (open) => open._tag === popover._tag
      );

      return isOpen
        ? { model: closePopover(model) }
        : {
            model: UiStruct.evolve(model, {
              popover: () => Option.some(popover),
            }),
          };
    },
    ClosedPopover: () => ({ model: closePopover(model) }),
    ChangedPopoverQuery: ({ query }) =>
      updatePopover(model, (popover) => withQuery(popover, query)),
    PickedPickerProvider: ({ provider }) =>
      updatePopover(model, (popover) =>
        Predicate.isTagged(popover, "ModelPicker")
          ? Popover.ModelPicker({
              query: "",
              highlighted: Option.none(),
              provider: Option.some(provider),
            })
          : popover
      ),
    MovedPopoverHighlight: ({ id }) =>
      Option.exists(model.popover, (popover) => isHighlighted(popover, id))
        ? keep(model)
        : updatePopover(model, (popover) => withHighlight(popover, id)),
    PickedModel: ({ model: chosen }) =>
      Option.exists(findListing(model, chosen), (listing) => !listing.available)
        ? keep(model)
        : chooseModel(model, chosen),
    ToggledFavoriteModel: ({ key }) =>
      saveSettingsStep(
        UiStruct.evolve(model, {
          settings: (settings) =>
            UiStruct.evolve(settings, {
              favoriteModels: () =>
                settings.favoriteModels.includes(key)
                  ? Array.filter(
                      settings.favoriteModels,
                      (favorite) => favorite !== key
                    )
                  : [...settings.favoriteModels, key],
            }),
        })
      ),
    PickedThinking: ({ level }) =>
      isDraftTarget(model)
        ? changeDraft(model, (draft) => ({
            ...draft,
            thinking: Option.some(level),
          }))
        : Option.match(model.context.thread, {
            onNone: () => ({ model: closePopover(model) }),
            onSome: (thread) => ({
              model: closePopover(model),
              commands: [
                ConfigureThread.make({
                  threadId: thread.id,
                  model: Option.none(),
                  thinkingLevel: Option.some(level),
                  draftKey: draftKey(model),
                }),
              ],
            }),
          }),
    PickedRuntimeMode: ({ mode }) =>
      changeDraft(model, (draft) => ({ ...draft, runtimeMode: mode })),
    PickedProject: ({ projectId }) => {
      const draft = activeDraft(model);

      const isEmptyDraft =
        draft.text.length === 0 && draft.attachments.length === 0;

      const retargeted = modifyActiveDraft(closePopover(model), (current) => ({
        ...current,
        projectId: Option.some(projectId),
        model: isEmptyDraft ? Option.none() : current.model,
        baseBranch: Option.none(),
      }));

      return {
        model: retargeted,
        commands: [focusEditor()],
        events: [ComposerEvents.ChoseDraftProject({ projectId })],
      };
    },
    ClickedAddProject: () => ({
      model: closePopover(model),
      events: [ComposerEvents.RequestedAddProject()],
    }),
    ClickedStartWithoutProject: () => ({
      model: closePopover(model),
      commands: [EnsureScratch.make({ draftKey: draftKey(model) })],
    }),
    PickedEnvMode: ({ mode }) =>
      changeDraft(model, (draft) => ({ ...draft, envMode: mode })),
    PickedBranch: ({ branch }) =>
      changeDraft(model, (draft) => ({
        ...draft,
        baseBranch: Option.some(branch),
      })),

    MeasuredFooter: ({ hostWidth, measurement, width }) => {
      const layout = resolveRestingComposerControlsLayout(
        measurement,
        hostWidth,
        Option.some(model.footer.layout)
      );

      const unchanged =
        Option.contains(model.footer.width, width) &&
        Equal.equals(layout, model.footer.layout);

      if (unchanged) {
        return keep(model);
      }

      const measured = UiStruct.evolve(model, {
        footer: () => ({ width: Option.some(width), layout }),
      });

      return {
        model: Option.exists(measured.popover, (popover) =>
          popoverHides(measured, popover)
        )
          ? closePopover(measured)
          : measured,
      };
    },
    ChangedSoftwareKeyboard: ({ open }) => ({
      model: UiStruct.evolve(model, { softKeyboardOpen: () => open }),
    }),

    DetectedPlatform: ({ isMac }) => ({
      model: UiStruct.evolve(model, { isMac: () => isMac }),
    }),
    LoadedDrafts: ({ drafts, read, tell }) => {
      const loaded = UiStruct.evolve(
        syncDrafts(model, model.storedDrafts, drafts, read),
        { draftsLoaded: () => true }
      );

      return {
        model: loaded,
        events: tell ? [ComposerEvents.FoundUnreadDrafts()] : [],
      };
    },
    LoadedSettings: ({ settings }) => ({
      model: UiStruct.evolve(model, { settings: () => settings }),
    }),
    MintedHomeDraft: ({ draftId }) => {
      const next = UiStruct.evolve(model, {
        homeDraftId: () => Option.some(draftId),
      });

      return { model: next, commands: moveHeroToDraftUrl(next) };
    },
    ElapsedDraftDebounce: ({ version }) =>
      version === model.draftsVersion && version > model.savedVersion
        ? { model, commands: [saveDraftsCommand(model)] }
        : keep(model),
    HidPage: () =>
      model.draftsVersion > model.savedVersion
        ? { model, commands: [saveDraftsCommand(model)] }
        : keep(model),
    ChangedStoredDrafts: () => ({
      model,
      commands: [saveDraftsCommand(model)],
    }),
    CompletedSaveDrafts: ({ read, stored, version, written }) =>
      Option.match(stored, {
        onNone: () =>
          notice(
            model,
            "Drafts could not be saved on this device. Keep this page open until you send."
          ),
        onSome: (drafts) => ({
          model: UiStruct.evolve(syncDrafts(model, written, drafts, read), {
            savedVersion: (current) => Math.max(current, version),
          }),
        }),
      }),

    SucceededModels: ({ catalog, epoch }) =>
      epoch === model.context.epoch || Option.isNone(model.catalog)
        ? {
            model: UiStruct.evolve(model, {
              catalog: () => Option.some(catalog),
            }),
          }
        : keep(model),
    SucceededSkills: ({ list, projectId }) => ({
      model: UiStruct.evolve(model, {
        skills: () => Option.some({ projectId, list: list.skills }),
      }),
    }),
    ElapsedPathSearchDebounce: ({ projectId, query }) =>
      answersPathSearch(model, projectId, query)
        ? { model, commands: [SearchEntries.make({ projectId, query })] }
        : keep(model),
    SucceededPathSearch: ({ projectId, query, result }) =>
      answersPathSearch(model, projectId, query)
        ? {
            model: UiStruct.evolve(model, {
              pathSearch: () => ({
                projectId: Option.some(projectId),
                query,
                pending: Option.none(),
                entries: result.entries,
                error: Option.none(),
              }),
            }),
          }
        : keep(model),
    FailedPathSearch: ({ message: reason, projectId, query }) =>
      answersPathSearch(model, projectId, query)
        ? {
            model: UiStruct.evolve(model, {
              pathSearch: () => ({
                projectId: Option.some(projectId),
                query,
                pending: Option.none(),
                entries: [],
                error: Option.some(reason),
              }),
            }),
          }
        : keep(model),
    SucceededBranches: ({ projectId, result }) => ({
      model: UiStruct.evolve(model, {
        branches: () => Option.some({ projectId, result }),
      }),
    }),
    SucceededScratch: ({ project }) => ({
      model: modifyActiveDraft(model, (draft) => ({
        ...draft,
        projectId: Option.some(project.id),
      })),
      commands: [focusEditor()],
    }),
    PreparedTurn: ({ attachments, draftKey: key, item, navigateTo }) => {
      const sent = UiStruct.evolve(model, {
        sending: (sending) => Record.remove(sending, key),
        draftsVersion: (version) => version + 1,
      });

      return {
        model: sent,
        commands: [saveDraftsCommand(sent)],
        events: [
          ComposerEvents.Submitted({
            draftKey: key,
            item,
            navigateTo,
            attachments,
          }),
        ],
      };
    },
    FailedPrepareTurn: ({
      attachments,
      draft,
      draftKey: key,
      message: reason,
    }) => {
      const restored = restoreDraft(
        UiStruct.evolve(model, {
          sending: (sending) => Record.remove(sending, key),
        }),
        key,
        draft,
        attachments
      );

      return {
        ...restored,
        model: UiStruct.evolve(restored.model, {
          notice: () =>
            Option.some({ draftKey: Option.some(key), text: reason }),
        }),
      };
    },
    FailedRequest: ({ draftKey: key, message: reason }) => ({
      model: UiStruct.evolve(model, {
        notice: () => Option.some({ draftKey: key, text: reason }),
      }),
    }),
    FailedLoad: ({ message: reason, projectId, what }) => {
      if (what === "models") {
        return {
          model: UiStruct.evolve(model, {
            catalogError: () => Option.some(reason),
          }),
        };
      }

      return Option.match(projectId, {
        onNone: () => keep(model),
        onSome: (id) =>
          what === "skills"
            ? {
                model: UiStruct.evolve(model, {
                  skills: () => Option.some({ projectId: id, list: [] }),
                }),
              }
            : {
                model: UiStruct.evolve(model, {
                  branches: () =>
                    Option.some({
                      projectId: id,
                      result: { current: Option.none(), branches: [] },
                    }),
                }),
              },
      });
    },
    CompletedRequest: () => keep(model),
    HandedToAttachments: ({ message: files }) => ({
      model,
      toAttachments: [files],
    }),
    ChangedContext: () =>
      contextChanged(model, inputs.props.context)
        ? inform(model, inputs.props.context)
        : keep(model),
    ReceivedAttachmentEvents: () =>
      Array.reduce(
        Array.filter(
          inputs.props.attachmentEvents,
          ({ seq }) => seq > model.handledAttachmentEvent
        ),
        keep(
          UiStruct.evolve(model, {
            handledAttachmentEvent: (handled) =>
              Math.max(handled, lastSeq(inputs.props.attachmentEvents)),
          })
        ),
        (done, { event }) =>
          andThen(
            done,
            receiveAttachmentEvent(done.model, inputs.attachments, event)
          )
      ),
    ReceivedRequests: () =>
      Array.reduce(
        Array.filter(
          inputs.props.requests,
          ({ seq }) => seq > model.handledRequest
        ),
        keep(
          UiStruct.evolve(model, {
            handledRequest: (handled) =>
              Math.max(handled, lastSeq(inputs.props.requests)),
          })
        ),
        (done, { request }) => andThen(done, answer(done.model, request))
      ),
    ChangedAttachments: () => keep(model),
    ChangedSettings: ({ followUpBehavior, sendShortcut }) =>
      keep(syncSettings(model, { followUpBehavior, sendShortcut })),
    NeededModels: ({ epoch }) => ({
      model,
      commands: [FetchModels.make({ epoch })],
    }),
    NeededSkills: ({ projectId }) => ({
      model,
      commands: [FetchSkills.make({ projectId })],
    }),
    NeededBranches: ({ projectId }) => ({
      model,
      commands: [FetchBranches.make({ projectId })],
    }),
    NeededHomeDraft: () => ({ model, commands: [MintHomeDraft.make()] }),
    PaintedAfterScratch: () => ({ model, commands: [focusEditor()] }),
  });

export interface ClientChoices {
  readonly sendShortcut: SendShortcut;
  readonly followUpBehavior: FollowUpBehavior;
}

export const syncSettings = (model: Model, choices: ClientChoices): Model =>
  model.settings.sendShortcut === choices.sendShortcut &&
  model.settings.followUpBehavior === choices.followUpBehavior
    ? model
    : UiStruct.evolve(model, {
        settings: (settings) =>
          UiStruct.evolve(settings, {
            sendShortcut: () => choices.sendShortcut,
            followUpBehavior: () => choices.followUpBehavior,
          }),
      });

const answer = (model: Model, request: ComposerRequest): Out =>
  ComposerRequest.match(request, {
    RestoreTurn: ({ attachments, item }) =>
      restoreTurn(model, item, attachments),
    RestoreScratchTurn: ({ attachments, item }) =>
      restoreScratchTurn(model, item, attachments),
    CarryIntoDraft: ({ text, threadId }) =>
      keep(carryIntoDraft(model, threadId, text)),
    PickDraftProject: ({ draftId, projectId }) =>
      keep(pickDraftProject(model, draftId, projectId)),
  });

export const settle = (
  next: ComposerStep,
  tray: Attachments.Model
): ComposerStep => {
  const model =
    !next.model.reconciled && next.model.draftsLoaded && tray.loaded
      ? reconcileAttachments(next.model, tray)
      : next.model;

  return reportDrafts(reportDraftKey({ ...next, model }));
};

const reportDraftKey = (next: ComposerStep): ComposerStep => {
  const key = draftKey(next.model);

  if (Equal.equals(key, next.model.reportedDraftKey)) {
    return next;
  }

  return {
    ...next,
    model: UiStruct.evolve(next.model, { reportedDraftKey: () => key }),
    events: [...next.events, ComposerEvents.ChangedDraftKey({ draftKey: key })],
  };
};

const RETRY_DRAFT_PREFIX = `draft:${retryDraftId("")}`;

const retryDraftIdsOf = (model: Model): ReadonlyArray<string> =>
  Object.keys(model.drafts)
    .filter((key) => key.startsWith(RETRY_DRAFT_PREFIX))
    .map((key) => key.slice("draft:".length));

type ReportedDrafts = Option.Option.Value<Model["reportedDrafts"]>;

export const reportedDraftsOf = (model: Model): ReportedDrafts => ({
  projectId: isDraftTarget(model)
    ? Option.map(draftProject(model), (project) => project.id)
    : Option.none(),
  retryDraftIds: retryDraftIdsOf(model),
});

const reportDrafts = (next: ComposerStep): ComposerStep => {
  const { model } = next;

  if (!model.draftsLoaded) {
    return next;
  }

  const { projectId, retryDraftIds } = reportedDraftsOf(model);

  const same = Option.exists(
    model.reportedDrafts,
    (reported) =>
      Equal.equals(reported.projectId, projectId) &&
      reported.retryDraftIds.length === retryDraftIds.length &&
      reported.retryDraftIds.every((id, index) => id === retryDraftIds[index])
  );

  if (same) {
    return next;
  }

  return {
    ...next,
    model: UiStruct.evolve(model, {
      reportedDrafts: () => Option.some({ projectId, retryDraftIds }),
    }),
    events: [
      ...next.events,
      ComposerEvents.ReportedDrafts({ projectId, retryDraftIds }),
    ],
  };
};

export const update = (
  model: Model,
  inputs: UpdateInputs,
  message: Message
): ComposerStep =>
  settle(settled(step(model, inputs, message)), inputs.attachments);
