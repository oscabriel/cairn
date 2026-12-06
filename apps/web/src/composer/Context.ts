import { buildComposerPromptHistoryEntries } from "@cairn/client-logic/ComposerPromptHistory";
import type {
  ComposerPromptHistoryEntry,
  ComposerPromptHistoryMessage,
} from "@cairn/client-logic/ComposerPromptHistory";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ModelDefaults } from "@cairn/protocol/Models";
import type { ProjectShell, ShellSnapshot } from "@cairn/protocol/Shell";
import type { ConversationView, Entry } from "@cairn/protocol/Thread";
import { Array, Option, Predicate, Record, Schema } from "effect";

import { AppRoute } from "../Route.ts";
import { ComposerTarget } from "./Model.ts";
import type { ComposerContext } from "./Model.ts";

const NO_PROJECTS: ReadonlyArray<ProjectShell> = [];

export interface ComposerContextInput {
  readonly route: AppRoute;
  readonly epoch: number;
  readonly hasClient: boolean;
  readonly live: boolean;
  readonly shell: Option.Option<ShellSnapshot>;
  readonly threadView: Option.Option<ConversationView>;
  readonly defaults: Option.Option<ModelDefaults>;
  readonly scratch: Option.Option<ScratchInput>;
}

export interface ScratchInput {
  readonly threadId: Option.Option<ThreadId>;
  readonly threadView: Option.Option<ConversationView>;
}

const HistoryMessage = Schema.Struct({
  role: Schema.String,
  content: Schema.Union([Schema.String, Schema.Array(Schema.Json)]),
});

const decodeHistoryMessage = Schema.decodeUnknownOption(HistoryMessage);

const decodeTextPart = Schema.decodeUnknownOption(
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })
);

const userTexts = (
  message: Schema.Json
): Option.Option<ComposerPromptHistoryMessage> => {
  const decoded = decodeHistoryMessage(message);

  return Option.map(decoded, (value) => ({
    id: "",
    role: value.role,
    texts: Predicate.isString(value.content)
      ? [value.content]
      : Array.getSomes(value.content.map((part) => decodeTextPart(part))).map(
          ({ text }) => text
        ),
  }));
};

const NO_PROMPTS: ReadonlyArray<ComposerPromptHistoryEntry> = [];

const decodeSender = Schema.decodeUnknownOption(
  Schema.Struct({ from: Schema.NonEmptyString })
);

const isUsersOwn = (entry: Entry): boolean =>
  entry.kind === "cairn.user" && Option.isSome(decodeSender(entry.data));

const promptsByEntries = new WeakMap<
  ReadonlyArray<Entry>,
  ReadonlyArray<ComposerPromptHistoryEntry>
>();

const lastPrompts = new Map<
  "last",
  ReadonlyArray<ComposerPromptHistoryEntry>
>();

const samePrompts = (
  left: ReadonlyArray<ComposerPromptHistoryEntry>,
  right: ReadonlyArray<ComposerPromptHistoryEntry>
): boolean =>
  left.length === right.length &&
  left.every(
    (entry, index) =>
      entry.id === right[index]?.id && entry.prompt === right[index]?.prompt
  );

const promptsOf = (
  entries: ReadonlyArray<Entry>
): ReadonlyArray<ComposerPromptHistoryEntry> => {
  const known = promptsByEntries.get(entries);

  if (known !== undefined) {
    return known;
  }

  const computed = buildComposerPromptHistoryEntries(
    Array.flatMap(entries, (entry) =>
      isUsersOwn(entry)
        ? Array.getSomes((entry.model ?? []).map(userTexts)).map((message) => ({
            ...message,
            id: String(entry.id),
          }))
        : []
    )
  );

  const previous = lastPrompts.get("last");

  let prompts = computed;

  if (computed.length === 0) {
    prompts = NO_PROMPTS;
  } else if (previous !== undefined && samePrompts(previous, computed)) {
    prompts = previous;
  }

  if (prompts.length > 0) {
    lastPrompts.set("last", prompts);
  }

  promptsByEntries.set(entries, prompts);

  return prompts;
};

const routedThread = (route: AppRoute): Option.Option<ThreadId> =>
  AppRoute.match(route, {
    Hero: () => Option.none(),
    Draft: () => Option.none(),
    Thread: ({ params }) => Option.some(params.threadId),
    Settings: () => Option.none(),
    Usage: () => Option.none(),
    NotFound: () => Option.none(),
  });

export const composerTarget = (route: AppRoute): ComposerTarget =>
  AppRoute.match(route, {
    Hero: () => ComposerTarget.Home(),
    Draft: ({ params }) => ComposerTarget.Draft({ draftId: params.draftId }),
    Thread: ({ params }) =>
      ComposerTarget.Thread({ threadId: params.threadId }),
    Settings: () => ComposerTarget.None(),
    Usage: () => ComposerTarget.None(),
    NotFound: () => ComposerTarget.None(),
  });

export const composerContext = (
  input: ComposerContextInput
): ComposerContext => {
  const threadId = Option.match(input.scratch, {
    onNone: () => routedThread(input.route),
    onSome: (scratch) => scratch.threadId,
  });

  const threadView = Option.match(input.scratch, {
    onNone: () => input.threadView,
    onSome: (scratch) => scratch.threadView,
  });

  const view = Option.isSome(threadId) ? threadView : Option.none();

  return {
    target: Option.match(input.scratch, {
      onNone: () => composerTarget(input.route),
      onSome: (scratch) =>
        ComposerTarget.Scratch({ threadId: scratch.threadId }),
    }),
    epoch: input.epoch,
    hasClient: input.hasClient,
    live: input.live,
    projects: Option.match(input.shell, {
      onNone: () => NO_PROJECTS,
      onSome: (shell) => shell.projects,
    }),
    thread: Option.flatMap(threadId, (id) =>
      Option.flatMap(input.shell, (shell) =>
        Array.findFirst(shell.threads, (thread) => thread.id === id)
      )
    ),
    inbox: Option.flatMap(view, (current) =>
      Record.get(current.docs, "pi.inbox")
    ),
    prompts: Option.match(view, {
      onNone: () => NO_PROMPTS,
      onSome: (current) => promptsOf(current.entries),
    }),
    defaults: input.defaults,
  };
};
