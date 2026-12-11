import { ConversationEntryId } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { Option, Result, Schema } from "effect";
import type { Html } from "effect/ui/html";

import type { Draft } from "../../domain/DraftStore.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { Sheet } from "../../kit/Sheet.ts";
import { hasEarlier } from "../../queries/TranscriptState.ts";
import type { TranscriptState } from "../../queries/TranscriptState.ts";
import type { ParsedEntry } from "./TranscriptParse.ts";

export const RewindKind = Schema.Literals(["editFrom", "forkAfter"]);

export type RewindKind = typeof RewindKind.Type;

export const Rewind = Schema.Struct({
  kind: RewindKind,
  entryId: Schema.Finite,
});

export type Rewind = typeof Rewind.Type;

export const canRewindThread = (
  isProjectThread: boolean,
  thread: Option.Option<ThreadRecord>
): boolean =>
  isProjectThread &&
  Option.exists(
    thread,
    (shown) =>
      !shown.archived &&
      Option.isNone(shown.lineage) &&
      shown.workspace._tag !== "ScratchDir"
  );

export const REWIND_WHILE_WORKING =
  "Stop the current run before going back to an earlier point.";

export const forkEntryOf = (
  rewind: Rewind,
  transcript: TranscriptState
): Result.Result<Option.Option<ConversationEntryId>, string> => {
  if (rewind.kind === "forkAfter") {
    return Result.succeed(
      Option.some(ConversationEntryId.make(rewind.entryId))
    );
  }

  const at = transcript.items.findIndex(
    (item) => item.entryId === rewind.entryId
  );
  const before = transcript.items[at - 1];

  if (at === -1) {
    return Result.fail("That message is no longer in the loaded transcript.");
  }

  if (before !== undefined) {
    return Result.succeed(
      Option.some(ConversationEntryId.make(before.entryId))
    );
  }

  return hasEarlier(transcript)
    ? Result.fail("Load earlier messages, then edit from here again.")
    : Result.succeed(Option.none());
};

export const carriedPromptOf = (
  rewind: Rewind,
  entries: ReadonlyArray<ParsedEntry>
): Option.Option<Draft> =>
  rewind.kind === "editFrom"
    ? Option.flatMap(
        Option.fromUndefinedOr(
          entries.find(
            (entry) => entry._tag === "User" && entry.entryId === rewind.entryId
          )
        ),
        (entry) =>
          entry._tag === "User"
            ? Option.some({ text: entry.text, attachments: entry.attachments })
            : Option.none()
      )
    : Option.none();

const TITLE: Readonly<Record<RewindKind, string>> = {
  editFrom: "Edit from here?",
  forkAfter: "Fork from this response?",
};

const CONFIRM: Readonly<Record<RewindKind, string>> = {
  editFrom: "Edit from here",
  forkAfter: "Fork",
};

const WHAT: Readonly<Record<RewindKind, string>> = {
  editFrom:
    "A new project thread replaces this one, with the conversation as it stood just before this message. Your prompt and its attachments wait in the new thread's composer, unsent.",
  forkAfter:
    "A new project thread replaces this one, with the conversation up to and including this response.",
};

const KEPT =
  "Files are not rewound. Subagents still running in this thread stop, as they do on a refresh. This thread stays readable as an earlier project thread.";

export interface RewindSheetInput<Msg> {
  readonly rewind: Option.Option<Rewind>;
  readonly busy: boolean;
  readonly onCancel: Msg;
  readonly onConfirm: Msg;
}

export const rewindSheet = <Msg>(
  h: Html.H<Msg>,
  input: RewindSheetInput<Msg>
) => {
  const kind = Option.match(input.rewind, {
    onNone: (): RewindKind => "editFrom",
    onSome: (shown) => shown.kind,
  });

  return Sheet(h, {
    id: "thread-rewind",
    title: TITLE[kind],
    kind: "dialog",
    layout: "text",
    role: "alertdialog",
    open: Option.isSome(input.rewind),
    closeLabel: "Close",
    onClose: () => input.onCancel,
    body: [
      h.p.class("mb-(--space-2)").children(WHAT[kind]),
      h.p.children(KEPT),
    ],
    actions: [
      Button(
        h,
        {
          ...buttonDefaults<Msg>(),
          variant: "ghost",
          onPress: Option.some(input.onCancel),
        },
        ["Cancel"]
      ),
      Button(
        h,
        {
          ...buttonDefaults<Msg>(),
          variant: "primary",
          isBusy: input.busy,
          onPress: Option.some(input.onConfirm),
        },
        [CONFIRM[kind]]
      ),
    ],
  });
};
