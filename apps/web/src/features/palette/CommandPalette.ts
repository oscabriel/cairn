import { BRAIN_KEY, BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { EarlierThread } from "@cairn/domain/views/EarlierThreadsQuery";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { Duration, Effect, Function, Match, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";

import { Settings, Theme } from "../../domain/ClientSettings.ts";
import { formatRoute, Route } from "../../domain/Route.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { SCRIM_CLASS } from "../../kit/Sheet.ts";
import { ThreadSearchQuery } from "../../queries/BrainCommands.ts";
import type { BrainCallFailed } from "../../queries/BrainCommands.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { CopyText, SaveClientSettings } from "../../queries/ClientCommands.ts";
import {
  CONTENT_SEARCH_LIMIT,
  ContentSearchOptions,
} from "../../queries/ContentSearchWire.ts";
import type {
  ContentMatch,
  ContentSearchResult,
} from "../../queries/ContentSearchWire.ts";
import {
  ContentSearchQuery,
  PathSearchQuery,
} from "../../queries/FileQueries.ts";
import type { PathSearch } from "../../queries/FileQueries.ts";
import {
  isThreadSearchable,
  searchableThreadQuery,
  THREAD_SEARCH_LIMIT,
} from "../../queries/ThreadSearchWire.ts";
import type { SearchedThreads } from "../../queries/ThreadSearchWire.ts";
import { BrainLine } from "../brains/BrainSwitcher.ts";
import { isApplePlatform, threadKeys } from "../shell/ThreadKeys.ts";
import { OpenFindAt } from "../thread/FindRequests.ts";
import {
  PanelRequest,
  PanelTab,
  RequestPanel,
} from "../thread/PanelRequests.ts";
import {
  ContentOption,
  contentSummaryOf,
  FILE_PICKER_LIMIT,
  fileRowsOf,
  markedTextOf,
  matchGroupsOf,
  modeAfterKey,
  NO_THREAD_TEXT,
  PaletteMode,
  searchFailureText,
} from "./PaletteFiles.ts";
import type { FileRow, MatchGroup, MatchRow, PickRow } from "./PaletteFiles.ts";
import {
  optionsOf,
  otherTheme,
  paletteSectionsOf,
  PaletteTarget,
  wrappedIndex,
} from "./PaletteItems.ts";
import type {
  PaletteItem,
  PaletteSection,
  PaletteSource,
} from "./PaletteItems.ts";
import {
  listedThreadsOf,
  MESSAGES_HEADING,
  messageRowsOf,
} from "./PaletteMessages.ts";
import type { MessageRow } from "./PaletteMessages.ts";

export const CommandPaletteProps = Schema.Struct({
  brainId: BrainId,
  brains: Schema.Array(BrainLine),
  open: Schema.Boolean,
  activeProject: Schema.Option(ProjectId),
  openThread: Schema.Option(ThreadId),
  theme: Theme,
  pageOrigin: Schema.String,
});

export type CommandPaletteProps = typeof CommandPaletteProps.Type;

export const CommandPaletteModel = Schema.Struct({
  mode: PaletteMode,
  query: Schema.String,
  highlighted: Schema.Finite,
  findAfterClose: Schema.Boolean,
  problem: Schema.Option(Schema.String),
  options: ContentSearchOptions,
});

export type CommandPaletteModel = typeof CommandPaletteModel.Type;

export const CommandPaletteMessage = UiSchema.TaggedEnum({
  ChangedQuery: { text: Schema.String },
  MovedHighlight: { step: Schema.Finite },
  PickedHighlighted: {},
  Picked: { target: PaletteTarget },
  RequestedClose: { escape: Schema.Boolean },
  Settled: { open: Schema.Boolean },
  PressedModeKey: {
    mode: Schema.Literals(["files", "contents"]),
    modal: Schema.Boolean,
  },
  ToggledOption: { option: ContentOption },
  CopiedLink: {},
  FailedCopy: {},
  SavedSettings: { settings: Settings },
  FailedSettings: {},
});

export type CommandPaletteMessage = typeof CommandPaletteMessage.Type;

export const CommandPaletteEvents = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Navigate: { path: Schema.String },
  ShowScratch: {},
  AddProject: {},
  SelectedBrain: { brainId: BrainId },
  ChangedClientSettings: { settings: Settings },
});

export const PALETTE_DIALOG_KEY = "command-palette";

export const PALETTE_LABEL = "Search threads and actions";

export const FILES_LABEL = "Go to a file";

export const CONTENTS_LABEL = "Search file contents";

export const FILE_SEARCH_DEBOUNCE = Duration.millis(100);

export const CONTENT_SEARCH_DEBOUNCE = Duration.millis(200);

export const MESSAGE_SEARCH_DEBOUNCE = Duration.millis(250);

const MODE_LABEL: Readonly<Record<PaletteMode, string>> = {
  command: PALETTE_LABEL,
  files: FILES_LABEL,
  contents: CONTENTS_LABEL,
};

const MODE_PLACEHOLDER: Readonly<Record<PaletteMode, string>> = {
  command: "Search threads and actions",
  files: "Search the thread's files by name",
  contents: "Search the thread's folder",
};

const OPTION_LABEL: Readonly<Record<ContentOption, string>> = {
  caseSensitive: "Match case",
  wholeWord: "Match whole word",
  regex: "Use regular expression",
};

const OPTION_GLYPH: Readonly<Record<ContentOption, string>> = {
  caseSensitive: "Aa",
  wholeWord: "ab",
  regex: ".*",
};

const CONTENT_OPTIONS: ReadonlyArray<ContentOption> = [
  "caseSensitive",
  "wholeWord",
  "regex",
];

const shownThreadOf = (
  props: CommandPaletteProps,
  model: CommandPaletteModel,
  mode: PaletteMode
): Option.Option<ThreadId> =>
  props.open && model.mode === mode ? props.openThread : Option.none();

export const fileSearchArgs = (
  props: CommandPaletteProps,
  model: CommandPaletteModel
) =>
  Option.map(shownThreadOf(props, model, "files"), (threadId) => ({
    brainId: props.brainId,
    scope: { _tag: "Thread" as const, threadId },
    query: model.query,
    limit: FILE_PICKER_LIMIT,
  }));

export const contentSearchArgs = (
  props: CommandPaletteProps,
  model: CommandPaletteModel
) =>
  Option.map(
    Option.filter(
      shownThreadOf(props, model, "contents"),
      () => model.query !== ""
    ),
    (threadId) => ({
      brainId: props.brainId,
      threadId,
      text: model.query,
      options: model.options,
      limit: CONTENT_SEARCH_LIMIT,
    })
  );

export const messageSearchArgs = (
  props: CommandPaletteProps,
  model: CommandPaletteModel
) =>
  props.open && model.mode === "command" && isThreadSearchable(model.query)
    ? Option.some({
        brainId: props.brainId,
        text: searchableThreadQuery(model.query),
        limit: THREAD_SEARCH_LIMIT,
      })
    : Option.none();

const CommandPaletteDef = Html.component({
  name: "CommandPalette",
  props: CommandPaletteProps,
  model: CommandPaletteModel,
  message: CommandPaletteMessage,
  events: CommandPaletteEvents,
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: ({ props }) => (props.open ? { key: BRAIN_KEY } : undefined),
    },
    earlier: {
      query: CairnUi.EarlierThreadsQuery,
      args: ({ props }) =>
        props.open && Option.isSome(props.activeProject)
          ? { input: { projectId: props.activeProject.value } }
          : undefined,
    },
    paths: {
      query: PathSearchQuery,
      args: ({ props, model }) =>
        Option.getOrUndefined(fileSearchArgs(props, model)),
      debounce: FILE_SEARCH_DEBOUNCE,
    },
    contents: {
      query: ContentSearchQuery,
      args: ({ props, model }) =>
        Option.getOrUndefined(contentSearchArgs(props, model)),
      debounce: CONTENT_SEARCH_DEBOUNCE,
    },
    messages: {
      query: ThreadSearchQuery,
      args: ({ props, model }) =>
        Option.getOrUndefined(messageSearchArgs(props, model)),
      debounce: MESSAGE_SEARCH_DEBOUNCE,
    },
  },
});

const Highlighted = Html.ref("CommandPalette.highlighted", "button");

const SearchField = Html.ref("CommandPalette.search", "input");

const LIST_ID = "command-palette-options";

export const findKeyInit = (apple: boolean) =>
  ({
    key: "f",
    code: "KeyF",
    ctrlKey: !apple,
    metaKey: apple,
    shiftKey: false,
    altKey: false,
    bubbles: true,
    cancelable: true,
  }) as const;

const userAgentOf = (): string => globalThis.navigator.userAgent;

export const PressFindKey = Command.make(
  "CommandPalette.PressFindKey",
  { args: {} },
  () =>
    Effect.sync(() => {
      globalThis.document.dispatchEvent(
        new KeyboardEvent(
          "keydown",
          findKeyInit(isApplePlatform(userAgentOf()))
        )
      );

      return Component.noop;
    })
);

export const threadAddressOf = (
  pageOrigin: string,
  brainId: BrainId,
  threadId: ThreadId
): string => `${pageOrigin}${formatRoute(Route.Thread({ brainId, threadId }))}`;

const sidebarOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >
): Option.Option<ShellSidebar> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const earlierOf = (
  result: AsyncResult.AsyncResult<
    { readonly items: ReadonlyArray<EarlierThread> },
    unknown
  >
): ReadonlyArray<EarlierThread> =>
  AsyncResult.isSuccess(result) ? result.value.items : [];

const sourceOf = (
  props: CommandPaletteProps,
  sidebar: Option.Option<ShellSidebar>,
  earlier: ReadonlyArray<EarlierThread>
): PaletteSource => ({
  brainId: props.brainId,
  brains: props.brains,
  sidebar,
  earlier,
  activeProject: props.activeProject,
  openThread: props.openThread,
  theme: props.theme,
  apple: isApplePlatform(userAgentOf()),
});

const CLEARED = {
  query: "",
  highlighted: 0,
  problem: Option.none<string>(),
};

const IN_COMMANDS = { ...CLEARED, mode: "command" as const };

const NO_OPTIONS: ContentSearchOptions = {
  caseSensitive: false,
  wholeWord: false,
  regex: false,
};

const pathsOf = (
  result: AsyncResult.AsyncResult<PathSearch, unknown>
): ReadonlyArray<FileRow> =>
  AsyncResult.isSuccess(result) ? fileRowsOf(result.value.entries) : [];

const matchesOf = (
  result: AsyncResult.AsyncResult<ContentSearchResult, unknown>
): ReadonlyArray<ContentMatch> =>
  AsyncResult.isSuccess(result) ? result.value.matches : [];

interface PaletteResults {
  readonly sidebar: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >;
  readonly earlier: AsyncResult.AsyncResult<
    { readonly items: ReadonlyArray<EarlierThread> },
    unknown
  >;
  readonly paths: AsyncResult.AsyncResult<PathSearch, unknown>;
  readonly contents: AsyncResult.AsyncResult<ContentSearchResult, unknown>;
  readonly messages: AsyncResult.AsyncResult<SearchedThreads, unknown>;
}

interface ListResults extends PaletteResults {
  readonly paths: AsyncResult.AsyncResult<PathSearch, BrainCallFailed>;
  readonly contents: AsyncResult.AsyncResult<
    ContentSearchResult,
    BrainCallFailed
  >;
  readonly messages: AsyncResult.AsyncResult<SearchedThreads, BrainCallFailed>;
}

const focusSearch = HtmlCommand.focus(SearchField, () => Component.noop);

const navigate = (path: string) => CommandPaletteEvents.Navigate({ path });

const handlePicked = CommandPaletteDef.update("Picked", ($, { target }) => {
  const cleared = $.evolve({ ...CLEARED, findAfterClose: false });

  return Match.valueTags(target, {
    OpenThread: ({ threadId }) =>
      cleared.emit(
        navigate(
          formatRoute(Route.Thread({ brainId: $.props.brainId, threadId }))
        )
      ),
    OpenThreadAt: ({ entryId, offset, query, threadId }) =>
      cleared
        .run(OpenFindAt.make({ threadId, request: { query, entryId, offset } }))
        .emit(
          navigate(
            formatRoute(Route.Thread({ brainId: $.props.brainId, threadId }))
          )
        ),
    OpenSettings: () =>
      cleared.emit(
        navigate(formatRoute(Route.Settings({ brainId: $.props.brainId })))
      ),
    OpenUsage: () =>
      cleared.emit(
        navigate(formatRoute(Route.Usage({ brainId: $.props.brainId })))
      ),
    ShowScratch: () => cleared.emit(CommandPaletteEvents.ShowScratch()),
    AddProject: () => cleared.emit(CommandPaletteEvents.AddProject()),
    ToggleTheme: () =>
      $.evolve({ problem: Option.none() }).run(
        SaveClientSettings.make({
          patch: { theme: otherTheme($.props.theme) },
        }).pipe(
          Command.match({
            onSuccess: (settings) =>
              CommandPaletteMessage.SavedSettings({ settings }),
            onFailure: () => CommandPaletteMessage.FailedSettings(),
          })
        )
      ),
    FindInThread: () =>
      $.evolve({ ...CLEARED, findAfterClose: true }).emit(
        CommandPaletteEvents.Closed()
      ),
    CopyThreadLink: ({ threadId }) =>
      $.evolve({ problem: Option.none() }).run(
        CopyText.make({
          text: threadAddressOf($.props.pageOrigin, $.props.brainId, threadId),
        }).pipe(
          Command.match({
            onSuccess: () => CommandPaletteMessage.CopiedLink(),
            onFailure: () => CommandPaletteMessage.FailedCopy(),
          })
        )
      ),
    SwitchBrain: ({ brainId }) =>
      cleared
        .emit(CommandPaletteEvents.Closed())
        .emit(CommandPaletteEvents.SelectedBrain({ brainId })),
    ShowFiles: () => $.evolve({ ...CLEARED, mode: "files" }).run(focusSearch),
    SearchContents: () =>
      $.evolve({ ...CLEARED, mode: "contents" }).run(focusSearch),
    OpenFile: ({ path, line }) =>
      Option.match($.props.openThread, {
        onNone: () => $.model,
        onSome: (threadId) =>
          $.evolve({ findAfterClose: false })
            .run(
              RequestPanel.make({
                threadId,
                request: PanelRequest.Open({
                  tab: PanelTab.File({
                    target: { path, line, column: Option.none() },
                    owner: Option.none(),
                  }),
                }),
              })
            )
            .emit(CommandPaletteEvents.Closed()),
      }),
  });
});

const pickRowsOf = (
  props: CommandPaletteProps,
  model: CommandPaletteModel,
  queries: PaletteResults
): ReadonlyArray<PickRow> =>
  Match.value(model.mode).pipe(
    Match.when("files", () => pathsOf(queries.paths)),
    Match.when("contents", () =>
      matchGroupsOf(matchesOf(queries.contents)).flatMap((group) => group.rows)
    ),
    Match.orElse(() => {
      const sections = sectionsFor(
        props,
        model,
        sidebarOf(queries.sidebar),
        earlierOf(queries.earlier)
      );

      return [
        ...optionsOf(sections),
        ...messageRowsFor(model, sections, queries.messages),
      ];
    })
  );

const messageRowsFor = (
  model: CommandPaletteModel,
  sections: ReadonlyArray<PaletteSection>,
  result: AsyncResult.AsyncResult<SearchedThreads, unknown>
): ReadonlyArray<MessageRow> =>
  isThreadSearchable(model.query) && AsyncResult.isSuccess(result)
    ? messageRowsOf(
        result.value.hits,
        listedThreadsOf(sections),
        result.value.text
      )
    : [];

const sectionsFor = (
  props: CommandPaletteProps,
  model: CommandPaletteModel,
  sidebar: Option.Option<ShellSidebar>,
  earlier: ReadonlyArray<EarlierThread>
): ReadonlyArray<PaletteSection> =>
  paletteSectionsOf(sourceOf(props, sidebar, earlier), model.query);

const shownHighlightOf = (
  model: CommandPaletteModel,
  options: ReadonlyArray<PickRow>
): Option.Option<number> =>
  options.length === 0
    ? Option.none()
    : Option.some(wrappedIndex(model.highlighted, options.length));

const handlePickedHighlighted = CommandPaletteDef.update(
  "PickedHighlighted",
  ($) => {
    const options = pickRowsOf($.props, $.model, $.queries);

    return Option.match(
      Option.flatMap(shownHighlightOf($.model, options), (index) =>
        Option.fromUndefinedOr(options[index])
      ),
      {
        onNone: () => $.model,
        onSome: (item) =>
          handlePicked(
            $,
            CommandPaletteMessage.Picked({ target: item.target })
          ),
      }
    );
  }
);

const handleMovedHighlight = CommandPaletteDef.update(
  "MovedHighlight",
  ($, { step }) => {
    const options = pickRowsOf($.props, $.model, $.queries);

    return Option.match(shownHighlightOf($.model, options), {
      onNone: () => $.model,
      onSome: (shown) =>
        $.evolve({
          highlighted: wrappedIndex(shown + step, options.length),
        }).run(
          HtmlCommand.scrollIntoView(Highlighted, () => Component.noop, {
            block: "nearest",
          })
        ),
    });
  }
);

const fieldKey = (key: {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly composing: boolean;
}): CommandPaletteMessage | undefined => {
  if (key.composing || key.ctrl || key.meta || key.alt) {
    return undefined;
  }

  switch (key.key) {
    case "ArrowDown": {
      return CommandPaletteMessage.MovedHighlight({ step: 1 });
    }
    case "ArrowUp": {
      return CommandPaletteMessage.MovedHighlight({ step: -1 });
    }
    case "Enter": {
      return CommandPaletteMessage.PickedHighlighted();
    }
    default: {
      return undefined;
    }
  }
};

export const paletteOptionId = (index: number): string =>
  `${LIST_ID}-${String(index)}`;

const ROW_CLASS = classNames(
  "flex min-h-10 w-full cursor-pointer scroll-my-1 items-center gap-2.5 rounded-(--radius-small) px-2.5 py-1.5 text-start outline-none hover:bg-select-1 pointer-coarse:min-h-(--hit-target)",
  TYPE.ui,
  FEEDBACK_MOTION
);

type H = Html.H<CommandPaletteMessage>;

const pickButton = (
  h: H,
  row: PickRow,
  index: number,
  active: boolean,
  rowClass: string
) => {
  const button = h.button
    .key(row.key)
    .attrs({
      type: "button",
      role: "option",
      id: paletteOptionId(index),
      tabindex: "-1",
      "aria-selected": active ? "true" : "false",
      "data-slot": "palette-option",
      "data-highlighted": active ? "true" : undefined,
    })
    .class(classNames(rowClass, active && "bg-select-2"))
    .on("click", CommandPaletteMessage.Picked({ target: row.target }));

  return active ? button.ref(Highlighted) : button;
};

const optionRow = (h: H, item: PaletteItem, index: number, active: boolean) =>
  pickButton(h, item, index, active, ROW_CLASS).children(
    h.span
      .attr("aria-hidden", "true")
      .class("inline-flex shrink-0 text-ink-3")
      .children(Icon(h, item.icon, "small")),
    h.span
      .class("flex min-w-0 flex-1 flex-col")
      .children(
        h.span.class("truncate text-ink-1", WEIGHT_MEDIUM).children(item.label),
        item.detail !== "" &&
          h.span.class("truncate text-ink-3", TYPE.small).children(item.detail)
      ),
    Option.isSome(item.hint) &&
      h.kbd
        .class(
          "shrink-0 font-(family-name:--font-code) text-ink-3 pointer-coarse:hidden",
          TYPE.micro
        )
        .children(item.hint.value)
  );

const fileRow = (h: H, row: FileRow, index: number, active: boolean) =>
  pickButton(h, row, index, active, ROW_CLASS).children(
    h.span
      .attr("aria-hidden", "true")
      .class("inline-flex shrink-0 text-ink-3")
      .children(Icon(h, "File", "small")),
    h.span
      .class("flex min-w-0 flex-1 flex-col")
      .children(
        h.span
          .class("truncate text-ink-1", WEIGHT_MEDIUM)
          .children(row.place.name),
        row.place.folder !== "" &&
          h.span
            .attr("data-slot", "palette-file-folder")
            .class("truncate text-ink-3", TYPE.small)
            .children(row.place.folder)
      )
  );

const MATCH_ROW_CLASS = classNames(
  "flex min-h-8 w-full cursor-pointer scroll-my-1 items-center gap-3 rounded-(--radius-small) px-2.5 py-1 text-start outline-none hover:bg-select-1 pointer-coarse:min-h-(--hit-target)",
  "font-(family-name:--font-code)",
  TYPE.small,
  FEEDBACK_MOTION
);

const matchRow = (h: H, row: MatchRow, index: number, active: boolean) =>
  pickButton(h, row, index, active, MATCH_ROW_CLASS).children(
    h.span
      .attr("data-slot", "palette-match-line")
      .class("w-10 shrink-0 text-end text-ink-3 tabular-nums")
      .children(String(row.match.line)),
    h.span
      .class("min-w-0 flex-1 truncate whitespace-pre text-ink-2")
      .children(
        markedTextOf(row.match.text, row.match.ranges).map((piece) =>
          piece.marked
            ? h.mark
                .class("rounded-(--radius-small) bg-accent-wash text-ink-1")
                .children(piece.text)
            : piece.text
        )
      )
  );

const GROUP_HEADING_CLASS = classNames(
  "px-2.5 pt-2 pb-1 text-ink-3",
  TYPE.micro,
  WEIGHT_MEDIUM
);

const notice = (h: H, text: string, role: "status" | "alert" | undefined) =>
  h.p
    .attrs({ role, "data-slot": "command-palette-empty" })
    .class(
      "px-2.5 py-6 text-center",
      role === "alert" ? "text-tone-failed" : "text-ink-3",
      TYPE.small
    )
    .children(text);

const emptyText = (sidebar: Option.Option<ShellSidebar>): string =>
  Option.isNone(sidebar)
    ? "Loading threads"
    : "No thread or action matches that.";

const messageRow = (h: H, row: MessageRow, index: number, active: boolean) =>
  pickButton(h, row, index, active, ROW_CLASS)
    .attr("data-slot", "palette-message")
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("inline-flex shrink-0 self-start pt-0.5 text-ink-3")
        .children(Icon(h, "MessageCircle", "small")),
      h.span.class("flex min-w-0 flex-1 flex-col").children(
        h.span.class("truncate text-ink-1", WEIGHT_MEDIUM).children(row.label),
        Option.match(row.excerpt, {
          onNone: () =>
            row.place !== "" &&
            h.span.class("truncate text-ink-3", TYPE.small).children(row.place),
          onSome: (excerpt) =>
            h.span
              .attr("data-slot", "palette-message-excerpt")
              .class("line-clamp-2 text-ink-2 md:truncate", TYPE.small)
              .children(
                h.span
                  .attr("data-source", excerpt.source)
                  .class("text-ink-3", WEIGHT_MEDIUM)
                  .children(`${excerpt.speaker}: `),
                markedTextOf(excerpt.text, excerpt.ranges).map((piece) =>
                  piece.marked
                    ? h.mark
                        .class("bg-transparent text-ink-1", WEIGHT_MEDIUM)
                        .children(piece.text)
                    : piece.text
                )
              ),
        }),
        Option.isSome(row.excerpt) &&
          row.place !== "" &&
          h.span
            .attr("data-slot", "palette-message-place")
            .class("truncate text-ink-3", TYPE.micro)
            .children(row.place)
      )
    );

const messageNotice = (
  h: H,
  text: string,
  role: "status" | "alert" | undefined,
  slot = "palette-messages-status"
) =>
  h.p
    .key(slot)
    .attrs({ role, "data-slot": slot })
    .class(
      "px-2.5 py-2",
      role === "alert" ? "text-tone-failed" : "text-ink-3",
      TYPE.small
    )
    .children(text);

const messagesBody = (
  h: H,
  rows: ReadonlyArray<MessageRow>,
  result: AsyncResult.AsyncResult<SearchedThreads, BrainCallFailed>,
  start: number,
  highlighted: Option.Option<number>
) =>
  AsyncResult.matchWithError(result, {
    onInitial: () => messageNotice(h, "Searching messages", "status"),
    onError: (failure) => messageNotice(h, searchFailureText(failure), "alert"),
    onDefect: () =>
      messageNotice(h, "The message search failed. Try again.", "alert"),
    onSuccess: ({ value }) => [
      ...(rows.length === 0
        ? [messageNotice(h, "No message matches that.", undefined)]
        : rows.map((row, offset) =>
            messageRow(
              h,
              row,
              start + offset,
              Option.contains(highlighted, start + offset)
            )
          )),
      value.partial &&
        messageNotice(
          h,
          "Some older threads were not searched. Add words to narrow the search.",
          undefined,
          "palette-messages-partial"
        ),
    ],
  });

const MESSAGES_GROUP = "messages";

const messagesGroup = (
  h: H,
  rows: ReadonlyArray<MessageRow>,
  result: AsyncResult.AsyncResult<SearchedThreads, BrainCallFailed>,
  start: number,
  highlighted: Option.Option<number>
) =>
  h.div
    .key(MESSAGES_GROUP)
    .attrs({
      role: "group",
      "aria-labelledby": `${LIST_ID}-${MESSAGES_GROUP}`,
      "aria-busy": AsyncResult.isWaiting(result) ? "true" : undefined,
      "data-slot": "palette-messages",
    })
    .class("flex flex-col gap-0.5")
    .children(
      h.div
        .attrs({ id: `${LIST_ID}-${MESSAGES_GROUP}`, role: "presentation" })
        .class(GROUP_HEADING_CLASS)
        .children(MESSAGES_HEADING),
      messagesBody(h, rows, result, start, highlighted)
    );

interface MessageSearch {
  readonly searched: boolean;
  readonly rows: ReadonlyArray<MessageRow>;
  readonly result: AsyncResult.AsyncResult<SearchedThreads, BrainCallFailed>;
}

const commandList = (
  h: H,
  sections: ReadonlyArray<PaletteSection>,
  sidebar: Option.Option<ShellSidebar>,
  highlighted: Option.Option<number>,
  messages: MessageSearch
) => {
  const count = optionsOf(sections).length;
  const found = messages.searched
    ? [messagesGroup(h, messages.rows, messages.result, count, highlighted)]
    : [];

  if (count === 0) {
    return [notice(h, emptyText(sidebar), undefined), ...found];
  }

  return [...commandSections(h, sections, highlighted), ...found];
};

const commandSections = (
  h: H,
  sections: ReadonlyArray<PaletteSection>,
  highlighted: Option.Option<number>
) =>
  sections.map((section, index) => {
    const start = sections
      .slice(0, index)
      .reduce((sum, before) => sum + before.items.length, 0);

    return h.div
      .key(section.group)
      .attrs({
        role: "group",
        "aria-labelledby": `${LIST_ID}-${section.group}`,
      })
      .class("flex flex-col gap-0.5")
      .children(
        h.div
          .attrs({ id: `${LIST_ID}-${section.group}`, role: "presentation" })
          .class(GROUP_HEADING_CLASS)
          .children(section.label),
        section.items.map((item, offset) =>
          optionRow(
            h,
            item,
            start + offset,
            Option.contains(highlighted, start + offset)
          )
        )
      );
  });

const filesList = (
  h: H,
  result: AsyncResult.AsyncResult<PathSearch, BrainCallFailed>,
  highlighted: Option.Option<number>
) =>
  AsyncResult.matchWithError(result, {
    onInitial: () => notice(h, "Searching files", "status"),
    onError: (failure) => notice(h, searchFailureText(failure), "alert"),
    onDefect: () => notice(h, "The file search failed. Try again.", "alert"),
    onSuccess: ({ value }) => {
      const rows = fileRowsOf(value.entries);

      return rows.length === 0
        ? notice(h, "No file name matches that.", undefined)
        : rows.map((row, index) =>
            fileRow(h, row, index, Option.contains(highlighted, index))
          );
    },
  });

const matchGroupView = (
  h: H,
  group: MatchGroup,
  start: number,
  highlighted: Option.Option<number>
) => {
  const headingId = `${LIST_ID}-match-${String(start)}`;

  return h.div
    .key(`group:${group.path}`)
    .attrs({
      role: "group",
      "aria-labelledby": headingId,
      "data-slot": "palette-match-group",
    })
    .class("flex flex-col")
    .children(
      h.div
        .attrs({ id: headingId, role: "presentation", title: group.path })
        .class("flex min-w-0 items-center gap-2 px-2.5 pt-2 pb-1", TYPE.small)
        .children(
          h.span
            .attr("aria-hidden", "true")
            .class("inline-flex shrink-0 text-ink-3")
            .children(Icon(h, "File", "small")),
          h.span
            .class("shrink-0 text-ink-1", WEIGHT_MEDIUM)
            .children(group.place.name),
          group.place.folder !== "" &&
            h.span
              .class("min-w-0 truncate text-ink-3")
              .children(group.place.folder),
          h.span
            .class(
              "ms-auto shrink-0 rounded-(--radius-round) bg-surface-sunken px-1.5 text-ink-3 tabular-nums",
              TYPE.micro
            )
            .children(String(group.rows.length))
        ),
      group.rows.map((row, offset) =>
        matchRow(
          h,
          row,
          start + offset,
          Option.contains(highlighted, start + offset)
        )
      )
    );
};

const contentsList = (
  h: H,
  model: CommandPaletteModel,
  result: AsyncResult.AsyncResult<ContentSearchResult, BrainCallFailed>,
  highlighted: Option.Option<number>
) => {
  if (model.query === "") {
    return notice(h, "Type to search the thread's folder.", undefined);
  }

  return AsyncResult.matchWithError(result, {
    onInitial: () => notice(h, "Searching", "status"),
    onError: (failure) => notice(h, searchFailureText(failure), "alert"),
    onDefect: () => notice(h, "The search failed. Try again.", "alert"),
    onSuccess: ({ value }) => {
      if (value.matches.length === 0) {
        return notice(
          h,
          "Nothing in the thread's folder matches that.",
          undefined
        );
      }

      const groups = matchGroupsOf(value.matches);

      return [
        h.p
          .key("summary")
          .attrs({ role: "status", "data-slot": "palette-match-summary" })
          .class("px-2.5 pt-1 text-ink-3", TYPE.micro)
          .children(contentSummaryOf(value.matches, value.truncated)),
        ...groups.map((group, index) =>
          matchGroupView(
            h,
            group,
            groups
              .slice(0, index)
              .reduce((sum, before) => sum + before.rows.length, 0),
            highlighted
          )
        ),
      ];
    },
  });
};

const optionToggle = (
  h: H,
  option: ContentOption,
  options: ContentSearchOptions
) =>
  h.button
    .key(`option:${option}`)
    .attrs({
      type: "button",
      "aria-label": OPTION_LABEL[option],
      "aria-pressed": options[option] ? "true" : "false",
      title: OPTION_LABEL[option],
      "data-slot": "palette-content-option",
    })
    .class(
      "inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-(--radius-small) px-1 font-(family-name:--font-code) text-ink-3 hover:bg-select-1 hover:text-ink-1 aria-pressed:bg-select-2 aria-pressed:text-ink-1 pointer-coarse:h-(--hit-target) pointer-coarse:min-w-(--hit-target)",
      TYPE.small,
      FEEDBACK_MOTION
    )
    .on("click", CommandPaletteMessage.ToggledOption({ option }))
    .children(OPTION_GLYPH[option]);

const POPUP_CLASS = classNames(
  "fixed inset-x-0 bottom-0 z-(--layer-sheet) flex h-[min(34rem,80dvh)] flex-col overflow-hidden rounded-t-(--radius-large) bg-surface-overlay pb-[env(safe-area-inset-bottom)] text-ink-1 shadow-(--elevation-3) outline-none",
  "md:inset-x-(--space-3) md:top-20 md:bottom-auto md:mx-auto md:h-auto md:max-h-[min(30rem,calc(100%-7rem))] md:max-w-xl md:rounded-(--radius-large) md:pb-0"
);

const CONTENTS_POPUP_CLASS = "md:h-[min(30rem,calc(100%-7rem))] md:max-w-2xl";

const listBody = (
  h: H,
  props: CommandPaletteProps,
  model: CommandPaletteModel,
  queries: ListResults,
  highlighted: Option.Option<number>
) => {
  if (model.mode !== "command" && Option.isNone(props.openThread)) {
    return notice(h, NO_THREAD_TEXT, undefined);
  }

  if (model.mode === "files") {
    return filesList(h, queries.paths, highlighted);
  }

  if (model.mode === "contents") {
    return contentsList(h, model, queries.contents, highlighted);
  }

  const sidebar = sidebarOf(queries.sidebar);
  const sections = sectionsFor(
    props,
    model,
    sidebar,
    earlierOf(queries.earlier)
  );

  return commandList(h, sections, sidebar, highlighted, {
    searched: isThreadSearchable(model.query),
    rows: messageRowsFor(model, sections, queries.messages),
    result: queries.messages,
  });
};

export const CommandPaletteNoDeps = CommandPaletteDef.make({
  init: () => ({ ...IN_COMMANDS, findAfterClose: false, options: NO_OPTIONS }),
  update: {
    ChangedQuery: ($, { text }) => $.evolve({ query: text, highlighted: 0 }),
    MovedHighlight: handleMovedHighlight,
    PickedHighlighted: handlePickedHighlighted,
    Picked: handlePicked,
    RequestedClose: ($, { escape }) =>
      escape && $.model.mode !== "command"
        ? $.evolve(IN_COMMANDS)
        : $.evolve({ ...CLEARED, findAfterClose: false }).emit(
            CommandPaletteEvents.Closed()
          ),
    PressedModeKey: ($, { mode, modal }) => {
      if (!$.props.open && modal) {
        return $.model;
      }

      return Option.match(modeAfterKey($.props.open, $.model.mode, mode), {
        onNone: () =>
          $.evolve({ ...CLEARED, findAfterClose: false }).emit(
            CommandPaletteEvents.Closed()
          ),
        onSome: (next) => {
          const shown = $.evolve({ ...CLEARED, mode: next });

          return $.props.open
            ? shown.run(focusSearch)
            : shown.emit(CommandPaletteEvents.Opened());
        },
      });
    },
    ToggledOption: ($, { option }) =>
      $.evolve({
        highlighted: 0,
        options: { ...$.model.options, [option]: !$.model.options[option] },
      }).run(focusSearch),
    Settled: ($, { open }) => {
      if (open) {
        return $.model;
      }

      const cleared = $.evolve({ ...IN_COMMANDS, findAfterClose: false });

      return $.model.findAfterClose
        ? cleared.run(PressFindKey.make())
        : cleared;
    },
    CopiedLink: ($) => $.evolve(CLEARED).emit(CommandPaletteEvents.Closed()),
    FailedCopy: ($) =>
      $.evolve({
        problem: Option.some(
          "The browser did not let Cairn copy the link. Copy it from the address bar."
        ),
      }),
    SavedSettings: ($, { settings }) =>
      $.evolve(CLEARED)
        .emit(CommandPaletteEvents.ChangedClientSettings({ settings }))
        .emit(CommandPaletteEvents.Closed()),
    FailedSettings: ($) =>
      $.evolve({
        problem: Option.some(
          "This browser could not save the theme. Try again, or change it in Settings."
        ),
      }),
  },
  subscriptions: () => [
    threadKeys<"palette", CommandPaletteMessage>(
      "palette",
      {
        "file-picker": (_index, modal) =>
          CommandPaletteMessage.PressedModeKey({ mode: "files", modal }),
        "content-search": (_index, modal) =>
          CommandPaletteMessage.PressedModeKey({ mode: "contents", modal }),
      },
      true
    ),
  ],
  view: (h, model) => {
    const { props } = h;
    const highlighted = shownHighlightOf(
      model,
      pickRowsOf(props, model, h.queries)
    );
    const label = MODE_LABEL[model.mode];

    return Dialog(h, {
      key: PALETTE_DIALOG_KEY,
      props: { open: props.open, modal: true },
      onEmit: {
        RequestedOpen: Function.constUndefined,
        RequestedClose: ({ reason }) =>
          CommandPaletteMessage.RequestedClose({
            escape: reason === "escape-key",
          }),
        Settled: ({ open }) => CommandPaletteMessage.Settled({ open }),
      },
      view: (dialog) => {
        const portal = dialog.portal(h.div);

        if (portal === undefined) {
          return h.div.class("contents");
        }

        return portal.attr("data-slot", "command-palette").children(
          dialog
            .backdrop(h.div)
            ?.attr("data-slot", "command-palette-scrim")
            .class(SCRIM_CLASS),
          dialog
            .popup(h.div)
            .attr("data-palette-mode", model.mode)
            .class(
              POPUP_CLASS,
              model.mode === "contents" && CONTENTS_POPUP_CLASS
            )
            .children(
              dialog.title(h.h2).class("sr-only").children(label),
              h.div
                .attr("aria-hidden", "true")
                .class(
                  "mx-auto mt-(--space-2) h-1 w-9 shrink-0 rounded-(--radius-round) bg-stroke-2 md:hidden"
                ),
              h.div
                .class(
                  "flex shrink-0 items-center gap-2 border-b border-stroke-1 px-(--space-4) py-(--space-3) text-ink-3"
                )
                .children(
                  Icon(h, model.mode === "files" ? "File" : "Search", "small"),
                  dialog
                    .initialFocus(h.input)
                    .ref(SearchField)
                    .attrs({
                      type: "text",
                      role: "combobox",
                      "data-slot": "command-palette-search",
                      "aria-label": label,
                      "aria-expanded": "true",
                      "aria-controls": LIST_ID,
                      "aria-autocomplete": "list",
                      "aria-activedescendant": Option.match(highlighted, {
                        onNone: Function.constUndefined,
                        onSome: paletteOptionId,
                      }),
                      placeholder: MODE_PLACEHOLDER[model.mode],
                      autocomplete: "off",
                      autocapitalize: "off",
                      spellcheck: "false",
                      enterkeyhint: "go",
                    })
                    .class(
                      "min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3",
                      TYPE.ui,
                      TOUCH_INPUT_TEXT
                    )
                    .value(model.query)
                    .on("input", ({ value }) =>
                      CommandPaletteMessage.ChangedQuery({ text: value })
                    )
                    .on("keydown", fieldKey, { preventDefault: true }),
                  model.mode === "contents" &&
                    h.div
                      .attrs({
                        role: "group",
                        "aria-label": "Search options",
                      })
                      .class("flex shrink-0 items-center gap-0.5")
                      .children(
                        CONTENT_OPTIONS.map((option) =>
                          optionToggle(h, option, model.options)
                        )
                      )
                ),
              h.div
                .attrs({
                  id: LIST_ID,
                  role: "listbox",
                  "aria-label": label,
                })
                .class(
                  "flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-1.5"
                )
                .children(listBody(h, props, model, h.queries, highlighted)),
              Option.isSome(model.problem) &&
                h.p
                  .attr("role", "alert")
                  .class(
                    "shrink-0 border-t border-stroke-1 px-(--space-4) py-2 text-tone-failed",
                    TYPE.small
                  )
                  .children(model.problem.value)
            )
        );
      },
    });
  },
});
