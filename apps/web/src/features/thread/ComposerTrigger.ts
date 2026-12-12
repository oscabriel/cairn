import { ThreadId } from "@cairn/domain/Ids";
import {
  isInsideRanges,
  isSkillMentionName,
  literalRanges,
  SKILL_MENTION_SIGIL,
  STARTS_WITH_SKILL_SIGIL,
} from "@cairn/domain/SkillMentions";
import { Option, Schema } from "effect";

import type { PathEntry } from "../../queries/BrainWire.ts";
import { linkDestinationCandidate } from "./FileLinks.ts";
import { THREAD_LINK_PREFIX } from "./ThreadLinks.ts";

export const SKILL_TRIGGER = "/skill";

export type ComposerTriggerKind = "commands" | "skills" | "mentions" | "paths";

export interface ComposerTrigger {
  readonly kind: ComposerTriggerKind;
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export interface AppliedText {
  readonly text: string;
  readonly caret: number;
}

const LAST_TOKEN = /\S+$/u;

const WORD_END = /^\S*/u;

const MAY_LIST_COMMANDS = /^\s*\/|\/skill|\p{Sc}/u;

const trigger = (
  kind: ComposerTriggerKind,
  start: number,
  end: number,
  query: string
): Option.Option<ComposerTrigger> => Option.some({ kind, start, end, query });

const isPathWord = (text: string, start: number, caret: number): boolean =>
  `${text.slice(start + 1, caret)}${WORD_END.exec(text.slice(caret))?.[0] ?? ""}`.includes(
    "/"
  );

const slashTrigger = (
  text: string,
  before: string,
  start: number,
  caret: number,
  token: string
): Option.Option<ComposerTrigger> => {
  if (isPathWord(text, start, caret)) {
    return Option.none();
  }

  if (before.slice(0, start).trim() === "") {
    return trigger("commands", start, caret, token.slice(1).toLowerCase());
  }

  return token.startsWith(SKILL_TRIGGER)
    ? trigger(
        "skills",
        start,
        caret,
        token.slice(SKILL_TRIGGER.length).replace(/^:/u, "").toLowerCase()
      )
    : Option.none();
};

const sigilTrigger = (
  text: string,
  start: number,
  caret: number,
  token: string
): Option.Option<ComposerTrigger> => {
  const sigil = STARTS_WITH_SKILL_SIGIL.exec(token)?.[0];

  if (sigil === undefined && !token.startsWith("@")) {
    return Option.none();
  }

  if (isInsideRanges(literalRanges(text), start)) {
    return Option.none();
  }

  if (sigil === undefined) {
    return trigger("paths", start, caret, token.slice(1));
  }

  const query = token.slice(sigil.length);

  return query === "" || isSkillMentionName(query)
    ? trigger("mentions", start, caret, query.toLowerCase())
    : Option.none();
};

export const composerTriggerOf = (
  text: string,
  caret: number
): Option.Option<ComposerTrigger> => {
  const before = text.slice(0, caret);
  const start = before.search(LAST_TOKEN);

  if (start === -1) {
    return Option.none();
  }

  const token = before.slice(start);

  return token.startsWith("/")
    ? slashTrigger(text, before, start, caret, token)
    : sigilTrigger(text, start, caret, token);
};

export const mayListCommands = (text: string): boolean =>
  MAY_LIST_COMMANDS.test(text);

export const withReplacement = (
  text: string,
  at: ComposerTrigger,
  replacement: string
): AppliedText => {
  const head = `${text.slice(0, at.start)}${replacement} `;

  return {
    text: `${head}${text.slice(at.end).replace(/^ /u, "")}`,
    caret: head.length,
  };
};

export const withoutTrigger = (
  text: string,
  at: ComposerTrigger
): AppliedText => {
  const head = text.slice(0, at.start);

  return {
    text: `${head}${text.slice(at.end).replace(/^ /u, "")}`,
    caret: head.length,
  };
};

export const insertedAtCaret = (
  text: string,
  caret: number,
  insertion: string
): AppliedText => {
  const before = text.slice(0, caret);
  const head = `${before === "" || /\s$/u.test(before) ? before : `${before} `}${insertion} `;

  return {
    text: `${head}${text.slice(caret).replace(/^ /u, "")}`,
    caret: head.length,
  };
};

export const skillMentionOf = (name: string): string =>
  `${SKILL_MENTION_SIGIL}${name}`;

const basenameOf = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

const escapedLabel = (label: string): string =>
  label.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");

const encodedDestination = (path: string): string =>
  encodeURI(path)
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("#", "%23")
    .replaceAll("?", "%3F")
    .replaceAll("\\", "%5C");

export const fileMentionOf = (entry: PathEntry): string => {
  const path = entry.kind === "directory" ? `${entry.path}/` : entry.path;
  const destination = encodedDestination(path);
  const linked = Option.isSome(linkDestinationCandidate(destination))
    ? destination
    : `./${destination}`;

  return `[${escapedLabel(basenameOf(entry.path))}](${linked})`;
};

export const threadMentionOf = (threadId: ThreadId, label: string): string =>
  `[${escapedLabel(label)}](${THREAD_LINK_PREFIX}${encodeURIComponent(threadId)})`;

export const projectMentionOf = (title: string, root: string): string =>
  `[${escapedLabel(title)}](${encodedDestination(root.endsWith("/") ? root : `${root}/`)})`;

export const THREAD_DRAG_TYPE = "application/x-cairn-thread";

export const THREAD_LABEL_DRAG_TYPE = "application/x-cairn-thread-label";

export interface DraggedThread {
  readonly threadId: ThreadId;
  readonly label: string;
}

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export const threadDragData = (
  dragged: DraggedThread
): Readonly<Record<string, string>> => ({
  [THREAD_DRAG_TYPE]: dragged.threadId,
  [THREAD_LABEL_DRAG_TYPE]: dragged.label,
  "text/plain": threadMentionOf(dragged.threadId, dragged.label),
});

export const draggedThreadOf = (
  data: Readonly<Record<string, string>>
): Option.Option<DraggedThread> =>
  Option.map(decodeThreadId(data[THREAD_DRAG_TYPE]), (threadId) => ({
    threadId,
    label: data[THREAD_LABEL_DRAG_TYPE] ?? "Thread",
  }));
