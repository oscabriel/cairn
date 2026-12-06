import { Array, Option, Schema } from "effect";

import { detectComposerTrigger } from "./ComposerTrigger.ts";
import type { ComposerTrigger } from "./ComposerTrigger.ts";

export const SendShortcut = Schema.Literals([
  "enter",
  "mod-enter-multiline",
  "mod-enter",
]);

export type SendShortcut = typeof SendShortcut.Type;

export const FollowUpBehavior = Schema.Literals(["queue", "steer"]);

export type FollowUpBehavior = typeof FollowUpBehavior.Type;

export type ComposerSubmissionIntent =
  | "foreground"
  | "alternate"
  | "background";

export type ComposerDispatchMode = "auto" | FollowUpBehavior;

export const composerRequiresModifier = (
  sendShortcut: SendShortcut,
  prompt: string
): boolean =>
  sendShortcut === "mod-enter" ||
  (sendShortcut === "mod-enter-multiline" && /[\r\n]/u.test(prompt));

export interface ComposerKeyEvent {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
  readonly repeat: boolean;
}

const IME_COMPOSITION_KEY_CODE = 229;

export const isImeCompositionKey = (event: ComposerKeyEvent): boolean =>
  event.isComposing || event.keyCode === IME_COMPOSITION_KEY_CODE;

export interface ComposerKeyContext {
  readonly isMac: boolean;
  readonly isSoftwareKeyboardOpen: boolean;
  readonly isDraftThread: boolean;
  readonly isRunning: boolean;
  readonly sendShortcut: SendShortcut;
  readonly prompt: string;
}

const hasMod = (event: ComposerKeyEvent, isMac: boolean): boolean =>
  isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

const boundCommand = (
  event: ComposerKeyEvent,
  context: ComposerKeyContext,
  requiresModifier: boolean
): Option.Option<"alternate" | "background" | "steerQueued"> => {
  if (event.key !== "Enter" || !hasMod(event, context.isMac)) {
    return Option.none();
  }

  const shortcut = {
    shift: event.shiftKey,
    alt: event.altKey,
  };

  const alternateNeedsShift = requiresModifier;

  const matches: ReadonlyArray<
    Option.Option<"alternate" | "background" | "steerQueued">
  > = [
    shortcut.shift && !shortcut.alt
      ? Option.some("steerQueued")
      : Option.none(),
    context.isRunning && !shortcut.alt && shortcut.shift === alternateNeedsShift
      ? Option.some("alternate")
      : Option.none(),
    context.isDraftThread && !shortcut.shift
      ? Option.some("background")
      : Option.none(),
    !context.isDraftThread && shortcut.alt && !shortcut.shift
      ? Option.some("background")
      : Option.none(),
  ];

  return Option.flatten(Array.findLast(matches, Option.isSome));
};

export const composerSubmissionIntentForKey = (
  event: ComposerKeyEvent,
  context: ComposerKeyContext
): Option.Option<ComposerSubmissionIntent> => {
  if (isImeCompositionKey(event) || event.repeat) {
    return Option.none();
  }

  if (
    context.isSoftwareKeyboardOpen &&
    event.key === "Enter" &&
    !event.metaKey &&
    !event.ctrlKey
  ) {
    return Option.none();
  }

  const requiresModifier = composerRequiresModifier(
    context.sendShortcut,
    context.prompt
  );

  const command = boundCommand(event, context, requiresModifier);

  if (Option.isSome(command)) {
    if (command.value === "alternate") {
      return Option.some("alternate");
    }

    if (command.value === "background") {
      return Option.some("background");
    }

    return Option.none();
  }

  if (event.key !== "Enter" || event.shiftKey || event.altKey) {
    return Option.none();
  }

  if (requiresModifier && !event.metaKey && !event.ctrlKey) {
    return Option.none();
  }

  return Option.some("foreground");
};

export const resolveComposerDispatchMode = (
  running: boolean,
  alternate: boolean,
  followUp: FollowUpBehavior
): ComposerDispatchMode => {
  if (!running) {
    return "auto";
  }

  if (!alternate) {
    return followUp;
  }

  return followUp === "queue" ? "steer" : "queue";
};

export const alternateFollowUp = (
  followUp: FollowUpBehavior
): FollowUpBehavior => (followUp === "queue" ? "steer" : "queue");

export interface PathSearchTarget {
  readonly projectId: string;
  readonly query: string;
}

export const isPathSuggestionCurrent = (
  searched: PathSearchTarget,
  trigger: Option.Option<ComposerTrigger>,
  projectId: string
): boolean =>
  Option.exists(
    trigger,
    (current) =>
      current.kind === "path" &&
      searched.projectId === projectId &&
      searched.query === current.query.trim()
  );

export const pastedPathQueryLength = (
  lineBefore: string,
  pasted: string
): number => {
  const trigger = detectComposerTrigger(lineBefore, lineBefore.length);

  if (!Option.exists(trigger, ({ kind }) => kind === "path")) {
    return 0;
  }

  return /^\S*/u.exec(pasted)?.[0].length ?? 0;
};

export const resolveComposerMenuActiveItemId = (
  itemIds: ReadonlyArray<string>,
  highlighted: Option.Option<string>,
  currentSearchKey: string,
  highlightedSearchKey: Option.Option<string>
): Option.Option<string> => {
  const keep = Option.filter(
    highlighted,
    (id) =>
      Option.contains(highlightedSearchKey, currentSearchKey) &&
      itemIds.includes(id)
  );

  return Option.isSome(keep) ? keep : Array.head(itemIds);
};

export const isTypeToFocusKey = (event: ComposerKeyEvent): boolean =>
  !isImeCompositionKey(event) &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey &&
  event.key.length === 1;
