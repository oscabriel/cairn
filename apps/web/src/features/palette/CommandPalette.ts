import { BRAIN_KEY, BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { EarlierThread } from "@cairn/domain/views/EarlierThreadsQuery";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { Effect, Function, Match, Option, Schema } from "effect";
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
import { CairnUi } from "../../queries/CairnUi.ts";
import { CopyText, SaveClientSettings } from "../../queries/ClientCommands.ts";
import { BrainLine } from "../brains/BrainSwitcher.ts";
import { isApplePlatform } from "../shell/ThreadKeys.ts";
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
  query: Schema.String,
  highlighted: Schema.Finite,
  findAfterClose: Schema.Boolean,
  problem: Schema.Option(Schema.String),
});

export type CommandPaletteModel = typeof CommandPaletteModel.Type;

export const CommandPaletteMessage = UiSchema.TaggedEnum({
  ChangedQuery: { text: Schema.String },
  MovedHighlight: { step: Schema.Finite },
  PickedHighlighted: {},
  Picked: { target: PaletteTarget },
  RequestedClose: {},
  Settled: { open: Schema.Boolean },
  CopiedLink: {},
  FailedCopy: {},
  SavedSettings: { settings: Settings },
  FailedSettings: {},
});

export type CommandPaletteMessage = typeof CommandPaletteMessage.Type;

export const CommandPaletteEvents = UiSchema.TaggedEnum({
  Closed: {},
  Navigate: { path: Schema.String },
  ShowScratch: {},
  AddProject: {},
  SelectedBrain: { brainId: BrainId },
  ChangedClientSettings: { settings: Settings },
});

export const PALETTE_DIALOG_KEY = "command-palette";

export const PALETTE_LABEL = "Search threads and actions";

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
  },
});

const Highlighted = Html.ref("CommandPalette.highlighted", "button");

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
  });
});

const sectionsFor = (
  props: CommandPaletteProps,
  model: CommandPaletteModel,
  sidebar: Option.Option<ShellSidebar>,
  earlier: ReadonlyArray<EarlierThread>
): ReadonlyArray<PaletteSection> =>
  paletteSectionsOf(sourceOf(props, sidebar, earlier), model.query);

const shownHighlightOf = (
  model: CommandPaletteModel,
  options: ReadonlyArray<PaletteItem>
): Option.Option<number> =>
  options.length === 0
    ? Option.none()
    : Option.some(wrappedIndex(model.highlighted, options.length));

const handlePickedHighlighted = CommandPaletteDef.update(
  "PickedHighlighted",
  ($) => {
    const options = optionsOf(
      sectionsFor(
        $.props,
        $.model,
        sidebarOf($.queries.sidebar),
        earlierOf($.queries.earlier)
      )
    );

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
    const options = optionsOf(
      sectionsFor(
        $.props,
        $.model,
        sidebarOf($.queries.sidebar),
        earlierOf($.queries.earlier)
      )
    );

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

const optionRow = (
  h: Html.H<CommandPaletteMessage>,
  item: PaletteItem,
  index: number,
  active: boolean
) => {
  const row = h.button
    .key(item.key)
    .attrs({
      type: "button",
      role: "option",
      id: paletteOptionId(index),
      tabindex: "-1",
      "aria-selected": active ? "true" : "false",
      "data-slot": "palette-option",
      "data-highlighted": active ? "true" : undefined,
    })
    .class(classNames(ROW_CLASS, active && "bg-select-2"))
    .on("click", CommandPaletteMessage.Picked({ target: item.target }))
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("inline-flex shrink-0 text-ink-3")
        .children(Icon(h, item.icon, "small")),
      h.span
        .class("flex min-w-0 flex-1 flex-col")
        .children(
          h.span
            .class("truncate text-ink-1", WEIGHT_MEDIUM)
            .children(item.label),
          item.detail !== "" &&
            h.span
              .class("truncate text-ink-3", TYPE.small)
              .children(item.detail)
        ),
      Option.isSome(item.hint) &&
        h.kbd
          .class(
            "shrink-0 font-(family-name:--font-code) text-ink-3 pointer-coarse:hidden",
            TYPE.micro
          )
          .children(item.hint.value)
    );

  return active ? row.ref(Highlighted) : row;
};

const emptyText = (sidebar: Option.Option<ShellSidebar>): string =>
  Option.isNone(sidebar)
    ? "Loading threads"
    : "No thread or action matches that.";

const POPUP_CLASS = classNames(
  "fixed inset-x-0 bottom-0 z-(--layer-sheet) flex h-[min(34rem,80dvh)] flex-col overflow-hidden rounded-t-(--radius-large) bg-surface-overlay pb-[env(safe-area-inset-bottom)] text-ink-1 shadow-(--elevation-3) outline-none",
  "md:inset-x-(--space-3) md:top-20 md:bottom-auto md:mx-auto md:h-auto md:max-h-[min(30rem,calc(100%-7rem))] md:max-w-xl md:rounded-(--radius-large) md:pb-0"
);

export const CommandPaletteNoDeps = CommandPaletteDef.make({
  init: () => ({ ...CLEARED, findAfterClose: false }),
  update: {
    ChangedQuery: ($, { text }) => $.evolve({ query: text, highlighted: 0 }),
    MovedHighlight: handleMovedHighlight,
    PickedHighlighted: handlePickedHighlighted,
    Picked: handlePicked,
    RequestedClose: ($) =>
      $.evolve({ ...CLEARED, findAfterClose: false }).emit(
        CommandPaletteEvents.Closed()
      ),
    Settled: ($, { open }) => {
      if (open) {
        return $.model;
      }

      const cleared = $.evolve({ ...CLEARED, findAfterClose: false });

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
  view: (h, model) => {
    const { props } = h;
    const sidebar = sidebarOf(h.queries.sidebar);
    const sections = sectionsFor(
      props,
      model,
      sidebar,
      earlierOf(h.queries.earlier)
    );
    const options = optionsOf(sections);
    const highlighted = shownHighlightOf(model, options);

    const listChildren = sections.map((section, index) => {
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
            .attrs({
              id: `${LIST_ID}-${section.group}`,
              role: "presentation",
            })
            .class("px-2.5 pt-2 pb-1 text-ink-3", TYPE.micro, WEIGHT_MEDIUM)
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

    return Dialog(h, {
      key: PALETTE_DIALOG_KEY,
      props: { open: props.open, modal: true },
      onEmit: {
        RequestedOpen: Function.constUndefined,
        RequestedClose: () => CommandPaletteMessage.RequestedClose(),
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
            .class(POPUP_CLASS)
            .children(
              dialog.title(h.h2).class("sr-only").children(PALETTE_LABEL),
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
                  Icon(h, "Search", "small"),
                  dialog
                    .initialFocus(h.input)
                    .attrs({
                      type: "text",
                      role: "combobox",
                      "data-slot": "command-palette-search",
                      "aria-label": PALETTE_LABEL,
                      "aria-expanded": "true",
                      "aria-controls": LIST_ID,
                      "aria-autocomplete": "list",
                      "aria-activedescendant": Option.match(highlighted, {
                        onNone: Function.constUndefined,
                        onSome: paletteOptionId,
                      }),
                      placeholder: "Search threads and actions",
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
                    .on("keydown", fieldKey, { preventDefault: true })
                ),
              h.div
                .attrs({
                  id: LIST_ID,
                  role: "listbox",
                  "aria-label": "Threads and actions",
                })
                .class(
                  "flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-1.5"
                )
                .children(
                  options.length === 0
                    ? h.p
                        .attr("data-slot", "command-palette-empty")
                        .class("px-2.5 py-6 text-center text-ink-3", TYPE.small)
                        .children(emptyText(sidebar))
                    : listChildren
                ),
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
