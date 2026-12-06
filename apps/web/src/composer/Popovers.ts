// Ported from github.com/pingdotgg/t3code at fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92:
// apps/web/src/components/chat/{ModelPickerContent,ProviderModelPicker}.tsx (the picker's search
// field, grouped rows with name, provider and favourite star), TraitsPicker.tsx, the runtime-mode
// select and BranchToolbar.tsx's workspace and branch menus. Kept: the popup glass, search field
// and row class strings and the favourites-first grouping. Changed: one popover is open at a time
// and it is the composer's own state (Base UI's popovers portal and anchor themselves; this one
// opens beside the composer card); the provider rail is a heading per provider; keyboard moves
// through the rows from the search field.
// The hero's project combobox is ported from apps/web/src/components/chat/DraftHeroHeadline.tsx
// (the "Search projects..." field, folder marks and "Add project" with FolderPlus) and
// apps/web/src/components/ui/combobox.tsx (the positioner and popup). Kept: the popup and row
// class strings and the row order. Changed: the popup is positioned by hand, `-top-11` against
// the composer card where Base UI anchors it to the headline's project button; the first row is
// always the highlighted one, so Enter picks it (Base UI highlights on keyboard or hover only).
//
// MIT License. Copyright (c) 2026 T3 Tools Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
// associated documentation files (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
// NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
// OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { modelPickerModelKey } from "@cairn/client-logic/ModelSearch";
import type { ProjectId } from "@cairn/protocol/Ids";
import type { ModelListing } from "@cairn/protocol/Models";
import { Array, Effect, Option, Predicate, Schema } from "effect";
import { Component, Mount, View } from "effect/ui";
import { Html } from "effect/ui/html";

import { filterBranches, resolveEnvModeLabel } from "../hero/ContextStrip.ts";
import type { Child } from "../ui/Child.ts";
import { FOCUS_RING_INSET } from "../ui/Classes.ts";
import {
  COMBOBOX_ITEM_CLASS,
  COMBOBOX_LIST_CLASS,
  COMBOBOX_POPUP_CLASS,
} from "../ui/Combobox.ts";
import { Folder, FolderPlus, Search, Star } from "../ui/Phosphor.ts";
import {
  activeDraft,
  isDraftTarget,
  isScratchTarget,
  pickableProjects,
} from "./Drafts.ts";
import { modeItems, overflowItems, thinkingItems } from "./Footer.ts";
import { icon } from "./Icon.ts";
import { Message } from "./Message.ts";
import { Model, Popover } from "./Model.ts";
import {
  FAVORITES_RAIL_ID,
  pickerProvider,
  pickerRail,
  pickerSection,
  providerLabel,
  resolvedModel,
  resolvedThinking,
  thinkingLabel,
  thinkingLevels,
} from "./Models.ts";
import type { PickerRailItem } from "./Models.ts";
import { hovered } from "./Pointer.ts";
import { MENU_ITEM_CLASS, POPUP_CLASS } from "./PopoverClasses.ts";
import { providerMark } from "./ProviderMark.ts";

type H = Html.H<Message>;

const ROW_CLASS =
  "flex min-h-8 items-center rounded-sm px-2 py-1 text-base outline-none not-data-disabled:hover:bg-select-2 data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-selected:bg-select-3 data-selected:text-ink-1 data-highlighted:bg-select-2 data-highlighted:text-ink-1 data-disabled:opacity-64 sm:min-h-7 sm:text-sm group relative w-full !min-w-0 max-w-full cursor-pointer";

const STAR_CLASS = `relative inline-flex cursor-pointer items-center justify-center rounded-[var(--control-radius)] border border-transparent size-7 sm:size-6 pointer-coarse:size-11 text-ink-2 hover:bg-select-2 hover:text-ink-1 -mr-1 shrink-0 ${FOCUS_RING_INSET}`;

const SEARCH_INPUT_CLASS = `w-full min-w-0 rounded-[inherit] bg-transparent placeholder:text-ink-3 h-7.5 ps-5 leading-7.5 text-sm sm:h-6.5 sm:leading-6.5 pointer-coarse:h-11 ${FOCUS_RING_INSET}`;

/** The rows of the open model picker, in display order, for keyboard movement. */
export const pickerRows = (model: Model): ReadonlyArray<ModelListing> =>
  Option.match(model.popover, {
    onNone: () => [],
    onSome: (popover) =>
      Popover.match(popover, {
        // Only models that can run: the keyboard must not pick one with no key (T30).
        ModelPicker: ({ query, provider }) =>
          pickerSection(model, query, provider).models.filter(
            (listing) => listing.available
          ),
        Thinking: () => [],
        RuntimeMode: () => [],
        Overflow: () => [],
        Project: () => [],
        EnvMode: () => [],
        Branch: () => [],
      }),
  });

const listingKey = (listing: ModelListing): string =>
  modelPickerModelKey(listing.provider, listing.modelId);

/** The row the keyboard is on: the one moved to, else the current model, else the first. */
const highlightedKey = (
  model: Model,
  highlighted: Option.Option<string>
): Option.Option<string> => {
  const keys = pickerRows(model).map(listingKey);

  const current = Option.map(resolvedModel(model), (ref) =>
    modelPickerModelKey(ref.provider, ref.modelId)
  );

  return Option.orElse(
    Option.orElse(
      Option.filter(highlighted, (key) => keys.includes(key)),
      () => Option.filter(current, (key) => keys.includes(key))
    ),
    () => Array.head(keys)
  );
};

/** The key a picker's arrow or Enter acts on. */
export const pickerKeyMessage = (
  model: Model,
  key: string
): Option.Option<Message> => {
  const highlighted = Option.flatMap(model.popover, (popover) =>
    Popover.match(popover, {
      ModelPicker: ({ highlighted: current }) => highlightedKey(model, current),
      Thinking: () => Option.none(),
      RuntimeMode: () => Option.none(),
      Overflow: () => Option.none(),
      Project: () => Option.none(),
      EnvMode: () => Option.none(),
      Branch: () => Option.none(),
    })
  );

  const rows = pickerRows(model);

  const index = Option.match(highlighted, {
    onNone: () => -1,
    onSome: (current) => rows.findIndex((row) => listingKey(row) === current),
  });

  switch (key) {
    case "Escape": {
      return Option.some(Message.ClosedPopover());
    }

    case "ArrowDown":
    case "ArrowUp": {
      const step = key === "ArrowDown" ? 1 : -1;

      const next =
        rows[(index + step + rows.length) % Math.max(1, rows.length)];

      return Option.map(Option.fromUndefinedOr(next), (row) =>
        Message.MovedPopoverHighlight({ id: listingKey(row) })
      );
    }

    case "Enter": {
      return Option.map(Option.fromUndefinedOr(rows[index]), (row) =>
        Message.PickedModel({
          model: { provider: row.provider, modelId: row.modelId },
        })
      );
    }

    default: {
      return Option.none();
    }
  }
};

/**
 * Puts the keyboard in an opened picker's search field once it mounts (T30), so typing filters,
 * Enter picks and Escape closes. Runs after commit and after the lazy popovers chunk loads.
 */
export const FocusPopoverInput = Mount.make(
  "cairn/composer/FocusPopoverInput",
  {},
  (element: HTMLInputElement) =>
    Effect.sync(() => {
      element.focus();

      return Component.noop;
    })
);

const searchField = (
  h: H,
  query: string,
  placeholder: string,
  onKey: (key: string) => Option.Option<Message>
) =>
  h.div.class("min-w-0 shrink-0 px-3 pt-2.5").children(
    h.div
      .class(
        "relative -translate-y-px border-b border-stroke-1 pb-1.5 transition-colors focus-within:border-stroke-focus"
      )
      .children(
        icon(
          h,
          Search,
          "search",
          "pointer-events-none absolute top-1.5 left-0 size-4 shrink-0 text-ink-3 pointer-coarse:top-3.5"
        ),
        h.input
          .attrs({
            type: "text",
            placeholder,
            "aria-label": placeholder,
            autocomplete: "off",
            spellcheck: "false",
            "data-testid": "composer-popover-search",
          })
          .value(query)
          .class(SEARCH_INPUT_CLASS)
          .on("input", ({ value }) =>
            Message.ChangedPopoverQuery({ query: value })
          )
          .on("keydown", ({ key }) => Option.getOrUndefined(onKey(key)), {
            preventDefault: true,
          })
          .onMount(FocusPopoverInput())
      )
  );

const modelRow = (
  model: Model,
  listing: ModelListing,
  highlighted: boolean,
  search: boolean,
  h: H
) => {
  const key = listingKey(listing);

  const selected = Option.exists(
    resolvedModel(model),
    (ref) =>
      ref.provider === listing.provider && ref.modelId === listing.modelId
  );

  const favorite = model.settings.favoriteModels.includes(key);

  // Under a provider's own heading the row needs no provider line; a search result names it.
  const provider = search
    ? Option.some(providerLabel(listing.provider))
    : Option.none<string>();

  const note = listing.available
    ? provider
    : Option.some(
        Option.match(provider, {
          onNone: () => "No key",
          onSome: (name) => `${name} (no key)`,
        })
      );

  return h.div
    .key(key)
    .attrs({
      role: "option",
      "aria-selected": selected ? "true" : "false",
      "data-slot": "combobox-item",
      "data-model-key": key,
      "data-selected": selected ? "" : undefined,
      "data-highlighted": highlighted ? "" : undefined,
      "data-disabled": listing.available ? undefined : "",
    })
    .class(ROW_CLASS)
    .on("pointermove", hovered(Message.MovedPopoverHighlight({ id: key })))
    .on(
      "click",
      Message.PickedModel({
        model: { provider: listing.provider, modelId: listing.modelId },
      })
    )
    .children(
      h.div
        .class("flex min-w-0 flex-1 items-center gap-2")
        .attr("data-slot", "combobox-item-content")
        .children(
          search
            ? providerMark(
                h,
                listing.provider,
                providerLabel(listing.provider),
                "size-3.5"
              )
            : null,
          h.div.class("min-w-0 flex-1 text-left").children(
            h.div
              .class("min-w-0 truncate text-sm leading-snug")
              .children(listing.name),
            Option.match(note, {
              onNone: () => null,
              onSome: (text) =>
                h.div
                  .class("truncate text-xs leading-snug text-ink-3")
                  .children(text),
            })
          ),
          h.button
            .attrs({
              type: "button",
              "aria-label": favorite
                ? "Remove from favorites"
                : "Add to favorites",
              "aria-pressed": favorite ? "true" : "false",
            })
            .class(STAR_CLASS)
            .on("click", Message.ToggledFavoriteModel({ key }))
            .children(
              icon(
                h,
                Star,
                "star",
                favorite ? "size-3.5 fill-current" : "size-3.5"
              )
            )
        )
    );
};

const RAIL_BUTTON_CLASS = `flex aspect-square w-full shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-2 hover:bg-select-4 hover:text-ink-1 aria-pressed:bg-select-3 aria-pressed:text-ink-1 ${FOCUS_RING_INSET}`;

const railButton = (h: H, item: PickerRailItem, picked: boolean) =>
  h.button
    .key(item.id)
    .attrs({
      type: "button",
      title: item.label,
      "aria-label": item.label,
      "aria-pressed": picked ? "true" : "false",
      "data-model-picker-provider": item.id,
    })
    .class(RAIL_BUTTON_CLASS)
    .on("click", Message.PickedPickerProvider({ provider: item.id }))
    .children(
      item.id === FAVORITES_RAIL_ID
        ? icon(h, Star, "star", "size-4.5 fill-current")
        : providerMark(h, item.id, item.label, "size-4.5")
    );

/** The provider rail down the picker's left edge: the favourites, then one mark per provider. */
const providerRail = (
  model: Model,
  query: string,
  provider: Option.Option<string>,
  h: H
) => {
  // While a search runs every provider is listed, so no rail entry reads as picked.
  const picked =
    query.trim().length > 0 ? Option.none() : pickerProvider(model, provider);

  return h.div
    .attrs({
      role: "group",
      "aria-label": "Providers",
      "data-model-picker-sidebar": "true",
    })
    .class(
      "flex w-11 shrink-0 flex-col gap-1 overflow-y-auto border-stroke-1 border-e bg-select-1 p-1 pointer-coarse:w-14"
    )
    .children(
      ...pickerRail(model).map((item) =>
        railButton(h, item, Option.contains(picked, item.id))
      )
    );
};

const THINKING_CHOICE_CLASS = `inline-flex min-h-7 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-[calc(var(--radius)-2px)] px-1 text-xs text-ink-2 hover:text-ink-1 aria-pressed:bg-surface-raised aria-pressed:font-medium aria-pressed:text-ink-1 pointer-coarse:min-h-11 ${FOCUS_RING_INSET}`;

/**
 * The picker's thinking levels: their own band under the models, one segmented choice for the
 * model the composer runs on. The pill names the model and its level together, so the one popover
 * sets both.
 */
const thinkingChoices = (model: Model, h: H): Child<Message> => {
  const levels = thinkingLevels(model);
  const current = resolvedThinking(model);

  return levels.length === 0
    ? null
    : h.div
        .attrs({
          role: "group",
          "aria-label": "Thinking",
          "data-testid": "composer-model-thinking",
        })
        .class(
          "flex shrink-0 items-center gap-3 border-stroke-1 border-t bg-select-1 px-3 py-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-1.5"
        )
        .children(
          h.div
            .class("shrink-0 font-medium text-ink-2 text-xs")
            .children("Thinking"),
          h.div
            .class(
              "flex min-w-0 flex-1 gap-0.5 rounded-(--radius) border border-stroke-1 bg-select-1 p-0.5"
            )
            .children(
              ...levels.map((level) =>
                h.button
                  .key(level)
                  .attrs({
                    type: "button",
                    "aria-pressed": Option.contains(current, level)
                      ? "true"
                      : "false",
                  })
                  .class(THINKING_CHOICE_CLASS)
                  .on("click", Message.PickedThinking({ level }))
                  .children(thinkingLabel(level))
              )
            )
        );
};

const modelPicker = (
  model: Model,
  query: string,
  highlighted: Option.Option<string>,
  provider: Option.Option<string>,
  h: H
) => {
  const active = highlightedKey(model, highlighted);
  const section = pickerSection(model, query, provider);

  const empty = Option.isNone(model.catalog) || section.models.length === 0;

  const listRows: ReadonlyArray<Child<Message>> = empty
    ? [
        h.p
          .class("p-2 text-center text-ink-2 text-sm")
          .children(
            Option.isNone(model.catalog)
              ? Option.getOrElse(model.catalogError, () => "Loading models...")
              : "No matching model."
          ),
      ]
    : [
        h.div
          .class("px-2 pt-1 pb-1 font-medium text-ink-2 text-xs")
          .children(section.label),
        ...section.models.map((listing) =>
          modelRow(
            model,
            listing,
            Option.contains(active, listingKey(listing)),
            section.search,
            h
          )
        ),
      ];

  return h.div
    .attrs({
      "data-model-picker-content": "true",
      "data-testid": "composer-model-list",
    })
    .class(
      "relative flex max-h-[min(22rem,40dvh)] w-[min(24rem,calc(100vw-1rem))] flex-col overflow-hidden bg-surface-overlay max-sm:max-h-[min(30rem,72dvh)] max-sm:w-full"
    )
    .children(
      h.div.class("flex min-h-0 flex-1").children(
        providerRail(model, query, provider, h),
        h.div.class("flex min-h-0 min-w-0 flex-1 flex-col").children(
          searchField(h, query, "Search models...", (key) =>
            pickerKeyMessage(model, key)
          ),
          h.div
            .attrs({ role: "listbox", "aria-label": section.label })
            .class("min-h-0 overflow-y-auto px-1 py-1.5")
            .children(...listRows)
        )
      ),
      thinkingChoices(model, h)
    );
};

const menuPanel = (h: H, label: string, rows: ReadonlyArray<Child<Message>>) =>
  h.div
    .attrs({ role: "menu", "aria-label": label })
    .class(
      "flex min-w-[min(12rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] flex-col p-1"
    )
    .children(...rows);

const plainRow = (
  h: H,
  key: string,
  onClick: Message,
  content: ReadonlyArray<Child<Message>>
) =>
  h.button
    .key(key)
    .attrs({ type: "button", role: "menuitem" })
    .class(`${MENU_ITEM_CLASS} w-full text-left`)
    .on("click", onClick)
    .children(...content);

const projectKeyMessage = (
  projects: ReadonlyArray<{ readonly id: ProjectId }>,
  key: string
): Option.Option<Message> => {
  if (key === "Escape") {
    return Option.some(Message.ClosedPopover());
  }

  return key === "Enter"
    ? Option.map(Array.head(projects), (project) =>
        Message.PickedProject({ projectId: project.id })
      )
    : Option.none();
};

const COMBOBOX_INPUT_CLASS =
  "w-full min-w-0 rounded-[inherit] outline-none placeholder:text-ink-3 [transition:background-color_5000000s_ease-in-out_0s] h-7.5 px-[calc(--spacing(2.5)-1px)] leading-7.5 sm:h-6.5 sm:leading-6.5";

/** One project row, t3code's combobox item: a folder mark and the title on up to two lines. */
const projectItem = (
  h: H,
  key: string,
  onClick: Message,
  title: string,
  mark: Child<Message>,
  highlighted: boolean
) =>
  h.div
    .key(key)
    .attrs({
      role: "option",
      "aria-selected": highlighted ? "true" : "false",
      // Enter picks the first row, so it is the highlighted one, as in t3code.
      "data-highlighted": highlighted ? "" : undefined,
      "data-slot": "combobox-item",
    })
    .class(COMBOBOX_ITEM_CLASS)
    .on("click", onClick)
    .children(
      h.div
        .attr("data-slot", "combobox-item-content")
        .class(
          "flex min-w-0 flex-1 items-center gap-2 [&_svg:not([class*='text-'])]:text-ink-2"
        )
        .children(
          h.span
            .attr("aria-hidden", "true")
            .class("inline-flex items-center justify-center size-4 shrink-0")
            .children(mark),
          h.span
            .attr("data-slot", "tooltip-trigger")
            .class("min-w-0 flex-1 text-sm")
            .children(
              h.span
                .class(
                  "min-w-0 line-clamp-2 whitespace-normal [overflow-wrap:anywhere]"
                )
                .children(title)
            )
        )
    );

const projectSearch = (
  h: H,
  query: string,
  onKey: (key: string) => Option.Option<Message>
) =>
  h.div.class("min-w-0 shrink-0 px-3 pt-2.5").children(
    h.div
      .class(
        "relative -translate-y-px border-b border-stroke-1 pb-1.5 transition-colors focus-within:border-stroke-focus"
      )
      .children(
        icon(
          h,
          Search,
          "search",
          "pointer-events-none absolute top-1.5 left-0 size-4 shrink-0 text-ink-3"
        ),
        h.div.class("relative w-full text-ink-1").children(
          h.span
            .attr("data-slot", "input-control")
            .class(
              "rounded-none bg-transparent text-sm [&_input]:h-6.5 [&_input]:ps-5 [&_input]:font-sans [&_input]:leading-6.5"
            )
            .children(
              h.input
                .attrs({
                  type: "text",
                  role: "combobox",
                  "aria-expanded": "true",
                  placeholder: "Search projects...",
                  "aria-label": "Search projects",
                  autocomplete: "off",
                  spellcheck: "false",
                  "data-slot": "combobox-input",
                })
                .value(query)
                .class(COMBOBOX_INPUT_CLASS)
                .on("input", ({ value }) =>
                  Message.ChangedPopoverQuery({ query: value })
                )
                .on("keydown", ({ key }) => Option.getOrUndefined(onKey(key)), {
                  preventDefault: true,
                })
                .onMount(FocusPopoverInput())
            )
        )
      )
  );

/**
 * The hero's project picker, drawn as t3code's project combobox: a search field over a scrolling
 * list of projects, then "Add project".
 */
const projectPicker = (model: Model, query: string, h: H) => {
  const needle = query.trim().toLowerCase();

  const projects = Array.filter(
    pickableProjects(model),
    (project) =>
      needle.length === 0 || project.title.toLowerCase().includes(needle)
  );

  const rows = [
    ...projects.map((project, index) =>
      projectItem(
        h,
        project.id,
        Message.PickedProject({ projectId: project.id }),
        project.title,
        icon(h, Folder, "folder", ""),
        index === 0
      )
    ),
    needle.length === 0
      ? projectItem(
          h,
          "add-project",
          Message.ClickedAddProject(),
          "Add project",
          icon(h, FolderPlus, "folder-plus", ""),
          false
        )
      : null,
  ];

  return h.div
    .attrs({ role: "dialog", "data-slot": "combobox-popup" })
    .class(COMBOBOX_LIST_CLASS)
    .children(
      projectSearch(h, query, (key) => projectKeyMessage(projects, key)),
      h.div
        .attrs({ role: "status", "data-slot": "combobox-empty" })
        .class("not-empty:p-2 text-center text-base text-ink-2 sm:text-sm"),
      h.div
        .attr("data-testid", "hero-project-list")
        .class("relative size-full min-h-0 overflow-hidden rounded-[inherit]")
        .children(
          h.div
            .attr("data-slot", "scroll-area-viewport")
            .class(
              "h-full max-h-[inherit] overflow-auto overscroll-contain rounded-[inherit] outline-none"
            )
            .children(
              h.div
                .attrs({
                  role: "listbox",
                  "aria-label": "Projects",
                  "data-slot": "combobox-list",
                })
                .class("not-empty:scroll-py-1 not-empty:px-1 not-empty:py-1")
                .children(...rows)
            )
        )
    );
};

const branchPicker = (model: Model, query: string, h: H) => {
  const branches = Option.match(model.branches, {
    onNone: () => [],
    onSome: ({ result }) =>
      filterBranches(result.branches, result.current, query),
  });

  const rows: ReadonlyArray<Child<Message>> =
    branches.length === 0
      ? [
          h.p
            .class("p-2 text-center text-ink-2 text-sm")
            .children(
              Option.isNone(model.branches)
                ? "Loading branches..."
                : "No matching branch."
            ),
        ]
      : branches.map((branch) =>
          plainRow(
            h,
            `${branch.isRemote ? "remote" : "local"}:${branch.name}`,
            Message.PickedBranch({ branch: branch.name }),
            [h.span.class("min-w-0 truncate").children(branch.name)]
          )
        );

  return h.div
    .attr("data-testid", "hero-branch-list")
    .class("flex w-72 max-w-[calc(100vw-2rem)] flex-col")
    .children(
      searchField(h, query, "Search branches...", (key) =>
        key === "Escape" ? Option.some(Message.ClosedPopover()) : Option.none()
      ),
      h.div
        .attrs({ role: "listbox", "aria-label": "Branches" })
        .class("flex max-h-72 flex-col overflow-y-auto p-1")
        .children(...rows)
    );
};

const envModeMenu = (model: Model, h: H) => {
  const current = activeDraft(model).envMode;

  return menuPanel(
    h,
    "Workspace",
    (["local", "worktree"] as const).map((mode) =>
      plainRow(h, mode, Message.PickedEnvMode({ mode }), [
        h.span.class("flex-1").children(resolveEnvModeLabel(mode)),
        current === mode
          ? h.span.class("text-ink-2 text-xs").children("Current")
          : null,
      ])
    )
  );
};

/**
 * Where the open popover sits: above the card for a docked composer and the scratch overlay's, at
 * the foot of their panes; below it in the hero.
 */
export const popoverSide = (model: Model): "top" | "bottom" =>
  isDraftTarget(model) && !isScratchTarget(model) ? "bottom" : "top";

const closeOnEscape = ({ key }: { readonly key: string }) =>
  key === "Escape" ? Message.ClosedPopover() : undefined;

/** The open popover's panel, with a backdrop that closes it, or nothing. */
export const popoverView = (model: Model, h: H) =>
  Option.match(model.popover, {
    onNone: () => null,
    onSome: (popover) => {
      const content = Popover.match(popover, {
        ModelPicker: ({ highlighted, query, provider }) =>
          modelPicker(model, query, highlighted, provider, h),
        Thinking: () => menuPanel(h, "Thinking", thinkingItems(model, h)),
        RuntimeMode: () => menuPanel(h, "Runtime mode", modeItems(model, h)),
        Overflow: () =>
          menuPanel(h, "More composer controls", overflowItems(model, h)),
        Project: ({ query }) => projectPicker(model, query, h),
        EnvMode: () => envModeMenu(model, h),
        Branch: ({ query }) => branchPicker(model, query, h),
      });

      // The model picker opens above the card even in the hero: its list is taller than the
      // room under the hero's composer.
      const side = Predicate.isTagged(popover, "ModelPicker")
        ? "top"
        : popoverSide(model);

      const anchored = Popover.match(popover, {
        // On a phone the picker is a sheet along the bottom of the screen: under the hero's
        // composer there is room for three rows, and the thinking band would fall off it.
        ModelPicker: () =>
          "left-0 max-sm:fixed max-sm:inset-x-2 max-sm:top-auto max-sm:bottom-[max(0.5rem,env(safe-area-inset-bottom))] max-sm:mt-0 max-sm:mb-0",
        Thinking: () => "left-0",
        RuntimeMode: () => "left-0",
        Overflow: () => "left-0",
        Project: () => "left-1/2 -translate-x-1/2",
        EnvMode: () => "left-0",
        Branch: () => "right-0",
      });

      return h.div.class("contents").children(
        h.button
          .attrs({ type: "button", "aria-label": "Close", tabindex: "-1" })
          .class("fixed inset-0 z-40 cursor-default bg-transparent")
          .on("click", Message.ClosedPopover()),
        Predicate.isTagged(popover, "Project")
          ? h.div
              .attrs({
                role: "presentation",
                "data-slot": "combobox-positioner",
                "data-side": side,
              })
              // t3code opens it 4 px under the headline's project button, which sits 44 px
              // above the card (the hero's pb-4, then the "or start without a project" line).
              .class(`absolute z-50 select-none ${anchored} -top-11`)
              .children(
                h.span
                  .class(`${COMBOBOX_POPUP_CLASS} w-72 overflow-hidden`)
                  .children(content)
              )
          : h.div
              .attrs({
                role: "dialog",
                "data-slot": "popover-popup",
                "data-side": side,
                "data-testid": `composer-popover-${popover._tag}`,
              })
              .class(
                `${POPUP_CLASS.replace("relative ", "")} absolute z-50 ${anchored} ${side === "top" ? "bottom-full mb-2" : "top-full mt-2"}`
              )
              .on("keydown", closeOnEscape, { preventDefault: true })
              .children(
                h.div
                  .attr("data-slot", "popover-viewport")
                  .class("relative size-full overflow-clip")
                  .children(content)
              )
      );
    },
  });

/** What the popovers draw from: the composer's Model as it is now. */
export const PopoverProps = Schema.Struct({ composer: Model });

/**
 * The composer's open popover, as its own chunk: the composer's card loads it with
 * `Component.lazy` (`Card.ts`) when a popover opens, and every Message it sends goes back to the
 * composer as an event.
 */
export const PopoverComponent = Html.component({
  name: "ComposerPopovers",
  props: PopoverProps,
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => popoverView(h.props.composer, h) ?? View.text(""),
});
