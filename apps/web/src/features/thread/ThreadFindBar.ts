import type { ThreadFindMatch } from "@cairn/domain/wire/Transcript";
import { Effect, Option, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Dismissal } from "effect/ui/kit";

import {
  classNames,
  FOCUS_RING,
  TOUCH_INPUT_TEXT,
  TYPE,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { PROBE } from "../../timeline/list/Place.ts";

export const FIND_HIGHLIGHT = "thread-find";

export const FIND_ACTIVE_HIGHLIGHT = "thread-find-active";

export const FIND_SKIPPED_SELECTOR = [
  '[role="toolbar"]',
  ".chat-markdown-codeblock-header",
  "button:not([data-findable])",
  "svg",
  '[aria-hidden="true"]',
  `[data-${PROBE}]`,
].join(", ");

export const isFindableText = (node: Node): boolean =>
  node.parentElement !== null &&
  node.parentElement.closest(FIND_SKIPPED_SELECTOR) === null;

export interface FoundRange {
  readonly range: Range;
  readonly active: boolean;
}

export const findRangesIn = (
  root: Element,
  query: string
): ReadonlyArray<FoundRange> => {
  const needle = query.trim().toLowerCase();
  const found: Array<FoundRange> = [];

  if (needle === "") {
    return found;
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      isFindableText(node)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT,
  });
  let node = walker.nextNode();

  while (node !== null) {
    const text = node.textContent?.toLowerCase() ?? "";
    const active =
      (node.parentElement?.closest("[data-find-active]") ?? null) !== null;
    let at = text.indexOf(needle);

    while (at !== -1) {
      const range = document.createRange();

      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      found.push({ range, active });
      at = text.indexOf(needle, at + needle.length);
    }

    node = walker.nextNode();
  }

  return found;
};

const CLOSED_DETAILS = 'details[data-slot="markdown-details"]:not([open])';

const revealRange = (range: Range) => {
  let closed = range.startContainer.parentElement?.closest(CLOSED_DETAILS);

  while (closed instanceof HTMLDetailsElement) {
    closed.open = true;
    closed = closed.parentElement?.closest(CLOSED_DETAILS);
  }
};

const clearHighlights = () => {
  CSS.highlights.delete(FIND_HIGHLIGHT);
  CSS.highlights.delete(FIND_ACTIVE_HIGHLIGHT);
};

const paint = (listId: string, query: string) => {
  const root = document.querySelector(`#${CSS.escape(listId)}`);

  if (root === null || query.trim() === "") {
    clearHighlights();

    return;
  }

  const found = findRangesIn(root, query);

  for (const { active, range } of found) {
    if (active) {
      revealRange(range);
    }
  }

  CSS.highlights.set(
    FIND_HIGHLIGHT,
    new Highlight(
      ...found.flatMap(({ active, range }) => (active ? [] : [range]))
    )
  );
  CSS.highlights.set(
    FIND_ACTIVE_HIGHLIGHT,
    new Highlight(
      ...found.flatMap(({ active, range }) => (active ? [range] : []))
    )
  );
};

const supportsHighlights = (): boolean =>
  "highlights" in CSS && typeof Highlight === "function";

export interface FindTarget {
  readonly listId: string;
  readonly query: string;
}

const OBSERVED: MutationObserverInit = {
  childList: true,
  subtree: true,
  characterData: true,
  attributeFilter: ["data-find-active"],
};

export const makePainter = (first: FindTarget) => {
  let current = first;
  let frame = 0;
  let observed: Element | null = null;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      paint(current.listId, current.query);
    });
  };
  const observer = new MutationObserver(schedule);
  const follow = (next: FindTarget) => {
    current = next;

    const root = document.querySelector(`#${CSS.escape(next.listId)}`);

    if (root !== observed) {
      observer.disconnect();
      observed = root;

      if (root !== null) {
        observer.observe(root, OBSERVED);
      }
    }

    paint(current.listId, current.query);
  };

  follow(first);

  return {
    follow,
    dispose: () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearHighlights();
    },
  };
};

export const HighlightFind = Mount.make(
  "HighlightThreadFind",
  { args: { listId: Schema.String, query: Schema.String } },
  (_node: HTMLElement, args, changes) =>
    supportsHighlights()
      ? Effect.gen(function* () {
          const painter = yield* Effect.acquireRelease(
            Effect.sync(() => makePainter(args)),
            (held) => Effect.sync(held.dispose)
          );

          yield* Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              painter.follow(next);
            })
          );

          return Component.noop;
        })
      : Effect.succeed(Component.noop)
);

export const FocusInput = Mount.make(
  "FocusInput",
  { args: { focusToken: Schema.Finite } },
  (node: HTMLInputElement, _args, changes) =>
    Stream.runForEach(changes, () =>
      Effect.sync(() => {
        node.focus();
        node.select();
      })
    ).pipe(Effect.as(Component.noop))
);

export const FindJump = Schema.Struct({
  entryId: Schema.Finite,
  offset: Schema.Finite,
});

export type FindJump = typeof FindJump.Type;

export const earlierMatchesOf = (
  found: Option.Option<ReadonlyArray<ThreadFindMatch>>,
  entriesOffset: number
): ReadonlyArray<ThreadFindMatch> =>
  Option.match(found, {
    onNone: () => [],
    onSome: (matches) =>
      matches.filter((match) => match.offset < entriesOffset),
  });

export const shownFindIndex = (
  findIndex: number,
  earlier: number,
  loaded: number
): number => {
  const total = earlier + loaded;

  return total === 0
    ? 0
    : Math.min(total - 1, Math.max(0, findIndex + earlier));
};

export type FindStep =
  | { readonly _tag: "None" }
  | { readonly _tag: "Loaded"; readonly index: number }
  | {
      readonly _tag: "Earlier";
      readonly findIndex: number;
      readonly jump: FindJump;
    };

export const findStepOf = (
  findIndex: number,
  step: number,
  earlier: ReadonlyArray<ThreadFindMatch>,
  loaded: number
): FindStep => {
  const total = earlier.length + loaded;

  if (total === 0) {
    return { _tag: "None" };
  }

  const shown = shownFindIndex(findIndex, earlier.length, loaded);
  const next = (shown + step + total * 2) % total;
  const target = earlier[next];

  return target === undefined
    ? { _tag: "Loaded", index: next - earlier.length }
    : {
        _tag: "Earlier",
        findIndex: next - earlier.length,
        jump: { entryId: target.entryId, offset: target.offset },
      };
};

export const jumpIndexOf = (
  entryIds: ReadonlyArray<Option.Option<number>>,
  jump: FindJump
): number => {
  const exact = entryIds.findIndex((id) => Option.contains(id, jump.entryId));

  if (exact !== -1) {
    return exact;
  }

  const after = entryIds.findIndex((id) =>
    Option.exists(id, (held) => held >= jump.entryId)
  );

  return Math.max(0, after);
};

export interface FindBarInput<Msg> {
  readonly listId: string;
  readonly query: string;
  readonly index: number;
  readonly total: number;
  readonly searching: boolean;
  readonly focusToken: number;
  readonly onChange: (query: string) => Msg;
  readonly onStep: (step: number) => Msg;
  readonly onClose: Msg;
}

const findButton = <Msg>(
  h: Html.H<Msg>,
  label: string,
  icon: IconName,
  message: Msg,
  disabled: boolean
) =>
  h.button
    .attrs({ type: "button", "aria-label": label, title: label })
    .disabled(disabled)
    .class(
      classNames(
        "inline-flex size-7 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-2 hover:bg-select-2 hover:text-ink-1 disabled:cursor-not-allowed disabled:opacity-40",
        FOCUS_RING
      )
    )
    .on("click", message)
    .children(Icon(h, icon, "small"));

export const findCountLabel = (
  index: number,
  total: number,
  query: string,
  searching: boolean
) => {
  if (query.trim() === "") {
    return "";
  }

  if (total === 0 && searching) {
    return "Searching";
  }

  return total === 0
    ? "No matches"
    : `${String(index + 1)} of ${String(total)}`;
};

export const findBar = <Msg>(h: Html.H<Msg>, input: FindBarInput<Msg>) =>
  h.div
    .key("find-bar")
    .attrs({
      "data-slot": "thread-find",
      role: "search",
      "aria-label": "Find in thread",
    })
    .class(
      "glass-bar absolute end-(--space-4) top-(--space-2) z-(--layer-raised) flex items-center gap-1 rounded-(--radius-medium) py-1 ps-2 pe-1 shadow-(--elevation-2)"
    )
    .onMount(
      Dismissal.TrackDismissal({ reasons: ["escape-key"] }).pipe(
        Mount.map(() => input.onClose)
      )
    )
    .children(
      h.span
        .class("inline-flex")
        .attr("data-slot", "thread-find-highlighter")
        .onMount(HighlightFind({ listId: input.listId, query: input.query }))
        .children(Icon(h, "Search", "small")),
      h.input
        .attrs({
          type: "search",
          "aria-label": "Find",
          placeholder: "Find in thread",
          value: input.query,
          "data-slot": "thread-find-input",
        })
        .class(
          "w-40 min-w-0 bg-transparent text-ink-1 outline-none placeholder:text-ink-3 sm:w-56",
          TYPE.ui,
          TOUCH_INPUT_TEXT
        )
        .onMount(FocusInput({ focusToken: input.focusToken }))
        .on("input", ({ value }) => input.onChange(value))
        .on("keydown", (payload) =>
          payload.key === "Enter" && !payload.composing
            ? input.onStep(payload.shift ? -1 : 1)
            : undefined
        ),
      h.span
        .attrs({ role: "status", "aria-live": "polite" })
        .class("min-w-16 text-end text-ink-3 tabular-nums", TYPE.small)
        .children(
          findCountLabel(input.index, input.total, input.query, input.searching)
        ),
      findButton(
        h,
        "Previous match",
        "ChevronUp",
        input.onStep(-1),
        input.total === 0
      ),
      findButton(
        h,
        "Next match",
        "ChevronDown",
        input.onStep(1),
        input.total === 0
      ),
      findButton(h, "Close find", "X", input.onClose, false)
    );
