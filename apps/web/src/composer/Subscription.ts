// The composer's streams: the parent's changes (its context, attachment events and requests, each
// keyed on what it depends on, so a change sends one Message), the brain's lists the context newly
// needs (models, skills, branches) and the home draft's id, the soft keyboard, the draft saver's
// 300 ms pause, the `@` search's 120 ms debounce, the `pagehide` flush, another tab's draft writes,
// and type-to-focus (a printable key pressed with focus on no field starts typing into the
// composer, from t3code's composerFocusRedirect.ts).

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

/** How long the `@` search waits for typing to pause. */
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

/**
 * Whether the editor is drawn. On the phone the request card takes the composer's slot and the
 * editor is hidden (`card/card.css`): a key then lands nowhere rather than in a draft the user
 * cannot see (W-1).
 */
const editorShown = (): boolean =>
  Option.exists(
    Option.fromNullishOr(
      document.querySelector(`[data-testid="${EDITOR_TEST_ID}"]`)
    ),
    (editor) => editor.getClientRects().length > 0
  );

/**
 * t3code's rule: only keys that land on nothing editable or interactive, with no popup open, and
 * only while the editor is drawn.
 */
const shouldRedirect = (event: KeyboardEvent): boolean =>
  !event.defaultPrevented &&
  isTypeToFocusKey({
    key: event.key,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    isComposing: event.isComposing,
    // oxlint-disable-next-line typescript/no-deprecated -- Safari marks its IME confirm keydown only by keyCode 229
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

/** The draft's folder project, whose branches the context strip offers. */
const branchProject = (model: Model) =>
  Option.filter(
    isDraftTarget(model) ? draftProject(model) : Option.none(),
    (project) => project.kind === "folder"
  );

// Each object a context carried, by the number its Subscription key names it by: the parent passes
// rows, arrays and documents through untouched (`Context.ts`), so a new number means a new value.
const objectNumbers = new WeakMap<object, number>();

let nextObjectNumber = 1;

/** A part of the context its Subscription key names: a row, an array or a document. */
type ContextPart =
  | ComposerContext["projects"]
  | ComposerContext["prompts"]
  | ThreadShell
  | ModelDefaults
  | Schema.Json;

/** The Subscription dep that stands for `value`: itself when plain, else one number per object. */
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

/** The target as one dep: its tag and the id it names. */
const targetDep = (target: ComposerTarget): string =>
  ComposerTarget.match(target, {
    None: () => "None",
    Home: () => "Home",
    Draft: ({ draftId }) => `Draft:${draftId}`,
    Thread: ({ threadId }) => `Thread:${threadId}`,
    Scratch: ({ threadId }) =>
      `Scratch:${Option.getOrElse(threadId, () => "")}`,
  });

/** The deps of the Subscription that tells the composer its context changed. */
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

/** The key of the Subscription that sends `ChangedContext` for `props`. */
export const contextSubscriptionKey = (props: ComposerProps): string =>
  Subscription.keyOf("composer/context", contextDeps(props.context));

/** `message` once, when `fire`, else nothing. */
const once = <A>(fire: boolean, message: A): Stream.Stream<A> =>
  fire ? Stream.make(message) : Stream.empty;

/**
 * The composer's subscriptions. The brain's lists (models, skills, branches) are asked for from
 * here, keyed on what they depend on, so a new connection or project fetches again and nothing
 * asks twice.
 */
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
