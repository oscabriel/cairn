import { isTypeToFocusKey } from "@cairn/client-logic/ComposerLogic";
import type { ModelDefaults } from "@cairn/protocol/Models";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Duration, Effect, Option, Predicate, Stream } from "effect";
import type { Schema } from "effect";
import { Subscription } from "effect/ui";

import {
  streamFromEventFilterMap,
  streamFromEventFilterMapPreventDefault,
} from "../dom/Events.ts";
import { storageChanges } from "../storage/TabChanges.ts";
import {
  DRAFT_SAVE_DEBOUNCE_MS,
  DRAFTS_STORAGE_KEY,
  draftProject,
  isDraftTarget,
  targetProject,
} from "./Drafts.ts";
import { EDITOR_TEST_ID } from "./Editor.ts";
import { Message } from "./Message.ts";
import { ComposerTarget, lastSeq } from "./Model.ts";
import type { ComposerContext, ComposerProps, Model } from "./Model.ts";
import { softwareKeyboardChanges } from "./SoftwareKeyboard.ts";

export const PATH_SEARCH_DEBOUNCE_MS = 120;

const EDITABLE =
  'input,textarea,select,[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"]';

const INTERACTIVE =
  'button,a[href],summary,[role="application"],[role="button"],[role="checkbox"],[role="menuitem"],[role="option"],[role="radio"],[role="switch"],[role="tab"]';

const FLOATING_LAYER =
  '[role="dialog"][aria-modal="true"],[data-slot="popover-popup"],[data-slot="menu-popup"],[data-slot="sheet-popup"]';

const pathContains = (event: Event, selector: string): boolean =>
  event
    .composedPath()
    .some(
      (target) => target instanceof Element && target.closest(selector) !== null
    );

const editorShown = (): boolean =>
  Option.exists(
    Option.fromNullishOr(
      document.querySelector(`[data-testid="${EDITOR_TEST_ID}"]`)
    ),
    (editor) => editor.getClientRects().length > 0
  );

const shouldRedirect = (event: KeyboardEvent): boolean =>
  !event.defaultPrevented &&
  isTypeToFocusKey({
    key: event.key,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    isComposing: event.isComposing,
    // oxlint-disable-next-line typescript/no-deprecated
    keyCode: event.keyCode,
    repeat: event.repeat,
  }) &&
  !pathContains(event, EDITABLE) &&
  !pathContains(event, INTERACTIVE) &&
  document.querySelector(FLOATING_LAYER) === null &&
  editorShown();

const typeToFocus = Stream.suspend(() =>
  streamFromEventFilterMapPreventDefault({
    target: document,
    type: "keydown",
    filterMapEvent: (event) =>
      shouldRedirect(event)
        ? Option.some(Message.TypedOutsideEditor({ text: event.key }))
        : Option.none(),
  })
);

const pageHides = Stream.suspend(() =>
  streamFromEventFilterMap({
    target: window,
    type: "pagehide",
    filterMapEvent: () => Option.some(Message.HidPage()),
  })
);

const after = <A>(millis: number, message: A): Stream.Stream<A> =>
  Stream.fromEffect(Effect.as(Effect.sleep(Duration.millis(millis)), message));

const branchProject = (model: Model) =>
  Option.filter(
    isDraftTarget(model) ? draftProject(model) : Option.none(),
    (project) => project.kind === "folder"
  );

const objectNumbers = new WeakMap<object, number>();

let nextObjectNumber = 1;

type ContextPart =
  | ComposerContext["projects"]
  | ComposerContext["prompts"]
  | ThreadShell
  | ModelDefaults
  | Schema.Json;

const identityDep = (value: ContextPart): Subscription.Dep => {
  if (!Predicate.isObject(value)) {
    return Predicate.isString(value) ||
      Predicate.isNumber(value) ||
      Predicate.isBoolean(value)
      ? value
      : null;
  }

  const known = objectNumbers.get(value);

  if (known !== undefined) {
    return known;
  }

  const number = nextObjectNumber;

  nextObjectNumber += 1;
  objectNumbers.set(value, number);

  return number;
};

const targetDep = (target: ComposerTarget): string =>
  ComposerTarget.match(target, {
    None: () => "None",
    Home: () => "Home",
    Draft: ({ draftId }) => `Draft:${draftId}`,
    Thread: ({ threadId }) => `Thread:${threadId}`,
    Scratch: ({ threadId }) =>
      `Scratch:${Option.getOrElse(threadId, () => "")}`,
  });

const contextDeps = (
  context: ComposerContext
): ReadonlyArray<Subscription.Dep> => [
  targetDep(context.target),
  context.epoch,
  context.hasClient,
  context.live,
  identityDep(context.projects),
  identityDep(Option.getOrNull(context.thread)),
  identityDep(Option.getOrNull(context.inbox)),
  identityDep(context.prompts),
  identityDep(Option.getOrNull(context.defaults)),
];

export const contextSubscriptionKey = (props: ComposerProps): string =>
  Subscription.keyOf("composer/context", contextDeps(props.context));

const once = <A>(fire: boolean, message: A): Stream.Stream<A> =>
  fire ? Stream.make(message) : Stream.empty;

export const subscriptions = (
  model: Model,
  props: ComposerProps
): ReadonlyArray<Subscription.Subscription<Message>> => {
  const skillsProject = Option.map(targetProject(model), ({ id }) => id);
  const branchesProject = Option.map(branchProject(model), ({ id }) => id);
  const loadedModels = Option.isSome(model.catalog);

  const loadedSkills = Option.exists(model.skills, (skills) =>
    Option.contains(skillsProject, skills.projectId)
  );

  const loadedBranches = Option.exists(model.branches, (branches) =>
    Option.contains(branchesProject, branches.projectId)
  );

  const needsHomeDraft =
    Predicate.isTagged(model.context.target, "Home") &&
    Option.isNone(model.homeDraftId);

  const { hasClient } = model.context;

  return [
    Subscription.make("composer/context", contextDeps(props.context), () =>
      Stream.make(Message.ChangedContext())
    ),
    Subscription.make(
      "composer/attachment-events",
      lastSeq(props.attachmentEvents),
      (seq) =>
        once(
          seq > model.handledAttachmentEvent,
          Message.ReceivedAttachmentEvents()
        )
    ),
    Subscription.make("composer/requests", lastSeq(props.requests), (seq) =>
      once(seq > model.handledRequest, Message.ReceivedRequests())
    ),
    Subscription.make(
      "composer/models",
      [model.context.epoch, hasClient, loadedModels],
      ([epoch]) =>
        once(hasClient && !loadedModels, Message.NeededModels({ epoch }))
    ),
    Subscription.make(
      "composer/skills",
      [Option.getOrNull(skillsProject), hasClient, loadedSkills],
      () =>
        Option.match(
          Option.filter(skillsProject, () => hasClient && !loadedSkills),
          {
            onNone: () => Stream.empty,
            onSome: (projectId) =>
              Stream.make(Message.NeededSkills({ projectId })),
          }
        )
    ),
    Subscription.make(
      "composer/branches",
      [Option.getOrNull(branchesProject), hasClient, loadedBranches],
      () =>
        Option.match(
          Option.filter(branchesProject, () => hasClient && !loadedBranches),
          {
            onNone: () => Stream.empty,
            onSome: (projectId) =>
              Stream.make(Message.NeededBranches({ projectId })),
          }
        )
    ),
    Subscription.make("composer/home-draft", needsHomeDraft, (needed) =>
      once(needed, Message.NeededHomeDraft())
    ),
    Subscription.make(
      "composer/software-keyboard",
      Stream.map(softwareKeyboardChanges, (open) =>
        Message.ChangedSoftwareKeyboard({ open })
      )
    ),
    Subscription.make("composer/page-hide", pageHides),
    Subscription.make(
      "composer/stored-drafts",
      Stream.suspend(() =>
        storageChanges(DRAFTS_STORAGE_KEY, Message.ChangedStoredDrafts())
      )
    ),
    Subscription.make("composer/type-to-focus", typeToFocus),
    Subscription.make(
      "composer/draft-save",
      [model.draftsVersion, model.savedVersion],
      ([version, saved]) =>
        version > saved
          ? after(
              DRAFT_SAVE_DEBOUNCE_MS,
              Message.ElapsedDraftDebounce({ version })
            )
          : Stream.empty
    ),
    Subscription.make(
      "composer/path-search",
      [
        Option.getOrNull(skillsProject),
        Option.getOrNull(model.pathSearch.pending),
      ],
      () =>
        Option.match(
          Option.all({
            projectId: skillsProject,
            query: model.pathSearch.pending,
          }),
          {
            onNone: () => Stream.empty,
            onSome: (search) =>
              after(
                PATH_SEARCH_DEBOUNCE_MS,
                Message.ElapsedPathSearchDebounce(search)
              ),
          }
        )
    ),
  ];
};
