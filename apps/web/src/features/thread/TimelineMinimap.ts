import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import type { UserTurnMark } from "./TranscriptModel.ts";

export const MINIMAP_MIN_TURNS = 3;

export const MINIMAP_PREVIEW_CHARS = 120;

const MARK_SELECTOR = '[data-slot="minimap-mark"]';

const preview = (text: string): string => {
  const flat = text.replaceAll(/\s+/gu, " ").trim();

  return flat.length > MINIMAP_PREVIEW_CHARS
    ? `${flat.slice(0, MINIMAP_PREVIEW_CHARS - 1)}…`
    : flat;
};

export const minimapFocusIndex = (
  key: string,
  current: number,
  count: number
): number | undefined => {
  if (count === 0) {
    return undefined;
  }

  if (key === "Home") {
    return 0;
  }

  if (key === "End") {
    return count - 1;
  }

  if (key === "ArrowUp") {
    return Math.max(0, current - 1);
  }

  return key === "ArrowDown" ? Math.min(count - 1, current + 1) : undefined;
};

interface ListTarget {
  listId: string;
}

const forwardWheel = (target: ListTarget) => (event: WheelEvent) => {
  const list = document.querySelector(`#${CSS.escape(target.listId)}`);

  if (list !== null) {
    event.preventDefault();
    list.scrollBy({ top: event.deltaY, left: 0 });
  }
};

const roveFocus = (node: HTMLElement) => (event: KeyboardEvent) => {
  const marks = [...node.querySelectorAll<HTMLElement>(MARK_SELECTOR)];
  const active = document.activeElement;
  const current = active instanceof HTMLElement ? marks.indexOf(active) : -1;
  const next = minimapFocusIndex(event.key, current, marks.length);

  if (next !== undefined) {
    event.preventDefault();
    marks[next]?.focus();
  }
};

export const MinimapGestures = Mount.make(
  "MinimapGestures",
  { args: { listId: Schema.String } },
  (node: HTMLElement, args, changes) =>
    Effect.gen(function* () {
      const target: ListTarget = { listId: args.listId };
      const wheel = forwardWheel(target);
      const keys = roveFocus(node);

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          node.addEventListener("wheel", wheel, { passive: false });
          node.addEventListener("keydown", keys);
        }),
        () =>
          Effect.sync(() => {
            node.removeEventListener("wheel", wheel);
            node.removeEventListener("keydown", keys);
          })
      );

      yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          target.listId = next.listId;
        })
      );

      return Component.noop;
    })
);

export interface MinimapInput<Msg> {
  readonly listId: string;
  readonly marks: ReadonlyArray<UserTurnMark>;
  readonly current: string;
  readonly onJump: (key: string) => Msg;
  readonly onIgnored: Msg;
}

export const timelineMinimap = <Msg>(
  h: Html.H<Msg>,
  input: MinimapInput<Msg>
) =>
  input.marks.length >= MINIMAP_MIN_TURNS &&
  h.nav
    .key("minimap")
    .attrs({ "data-slot": "timeline-minimap", "aria-label": "Turns" })
    .class(
      "group/minimap absolute start-1 top-1/2 z-(--layer-raised) hidden max-h-[60%] -translate-y-1/2 flex-col items-start gap-1 py-2 ps-1 [@media(hover:hover)_and_(pointer:fine)]:flex"
    )
    .onMount(
      MinimapGestures({ listId: input.listId }).pipe(
        Mount.map(() => input.onIgnored)
      )
    )
    .children(
      input.marks.map((mark, index) =>
        h.button
          .key(mark.key)
          .attrs({
            type: "button",
            "aria-label": `Turn ${String(index + 1)}: ${preview(mark.prompt)}`,
            "aria-current": mark.key === input.current ? "true" : undefined,
            "data-slot": "minimap-mark",
          })
          .class(
            classNames(
              "group/mark relative flex h-2 min-h-px w-6 shrink cursor-pointer items-center justify-start",
              FOCUS_RING
            )
          )
          .on("click", input.onJump(mark.key))
          .children(
            h.span
              .attr("data-slot", "minimap-bar")
              .class("h-0.5 rounded-full transition-[width,background-color]"),
            h.span
              .attr("aria-hidden", "true")
              .class(
                "glass-bar pointer-events-none absolute start-7 top-1/2 hidden w-64 -translate-y-1/2 flex-col gap-0.5 rounded-(--radius-medium) px-2.5 py-1.5 text-start shadow-(--elevation-2) group-hover/mark:flex group-focus-visible/mark:flex",
                TYPE.small
              )
              .children(
                h.span
                  .class("line-clamp-2 text-ink-1")
                  .children(preview(mark.prompt)),
                mark.answer !== "" &&
                  h.span
                    .class("line-clamp-2 text-ink-3", TYPE.micro)
                    .children(preview(mark.answer))
              )
          )
      )
    );
