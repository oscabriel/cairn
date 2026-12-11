import { Effect, Option, Queue, Stream } from "effect";
import type { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { classNames, FOCUS_RING_INSET } from "./Classes.ts";

export const RESIZE_STEP = 32;

export interface EdgeResized {
  readonly width: number;
  readonly wanted: number;
}

export interface ResizableEdge {
  readonly hostOf: (handle: HTMLElement) => Option.Option<HTMLElement>;
  readonly growsToward: "left" | "right";
  readonly clamp: (wanted: number, host: HTMLElement) => number;
  readonly show: (host: HTMLElement, resized: EdgeResized) => void;
  readonly settle: (
    host: HTMLElement,
    resized: EdgeResized,
    startWidth: number
  ) => void;
}

interface Drag {
  readonly startX: number;
  readonly startWidth: number;
  resized: EdgeResized;
  moved: boolean;
}

const keyDirection = (key: string): Option.Option<number> => {
  if (key === "ArrowRight") {
    return Option.some(1);
  }

  return key === "ArrowLeft" ? Option.some(-1) : Option.none();
};

export const edgeResizes = (
  handle: HTMLElement,
  edge: ResizableEdge
): Stream.Stream<EdgeResized> =>
  Stream.callback<EdgeResized>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const toward = edge.growsToward === "right" ? 1 : -1;
        const held: { drag: Option.Option<Drag> } = { drag: Option.none() };
        const finish = () => {
          const host = edge.hostOf(handle);

          if (
            Option.isSome(held.drag) &&
            held.drag.value.moved &&
            Option.isSome(host)
          ) {
            edge.settle(
              host.value,
              held.drag.value.resized,
              held.drag.value.startWidth
            );
            Queue.offerUnsafe(queue, held.drag.value.resized);
          }

          held.drag = Option.none();
        };
        const listen = <K extends keyof HTMLElementEventMap>(
          name: K,
          react: (event: HTMLElementEventMap[K]) => void
        ) => {
          handle.addEventListener(name, react, { signal: controller.signal });
        };

        listen("pointerdown", (event) => {
          const host = edge.hostOf(handle);

          if (event.button !== 0 || Option.isNone(host)) {
            return;
          }

          const { width } = host.value.getBoundingClientRect();

          event.preventDefault();
          handle.setPointerCapture(event.pointerId);
          held.drag = Option.some({
            startX: event.clientX,
            startWidth: width,
            resized: { width, wanted: width },
            moved: false,
          });
        });
        listen("pointermove", (event) => {
          const host = edge.hostOf(handle);

          if (Option.isNone(held.drag) || Option.isNone(host)) {
            return;
          }

          const drag = held.drag.value;
          const wanted =
            drag.startWidth + toward * (event.clientX - drag.startX);

          drag.resized = { width: edge.clamp(wanted, host.value), wanted };
          drag.moved = true;
          edge.show(host.value, drag.resized);
        });
        listen("pointerup", finish);
        listen("pointercancel", finish);
        listen("lostpointercapture", finish);
        listen("keydown", (event) => {
          const host = edge.hostOf(handle);
          const direction = keyDirection(event.key);

          if (Option.isNone(direction) || Option.isNone(host)) {
            return;
          }

          event.preventDefault();

          const width = edge.clamp(
            host.value.getBoundingClientRect().width +
              direction.value * toward * RESIZE_STEP,
            host.value
          );
          const resized = { width, wanted: width };

          edge.show(host.value, resized);
          Queue.offerUnsafe(queue, resized);
        });

        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
        })
    )
  );

export interface ResizeHandle {
  readonly label: string;
  readonly slot: string;
  readonly side: "left" | "right";
  readonly from: "md" | "lg";
}

const SIDE_CLASS = { left: "-left-1", right: "-right-1" } as const;

const FROM_CLASS = { md: "md:block", lg: "lg:block" } as const;

export const resizeHandle = <Msg>(
  h: Html.H<Msg>,
  handle: ResizeHandle,
  mount: Mount.Issued<Msg, never, HTMLElement, never>
) =>
  h.div
    .attrs({
      role: "separator",
      "aria-orientation": "vertical",
      "aria-label": handle.label,
      tabindex: "0",
      "data-slot": handle.slot,
    })
    .class(
      classNames(
        "absolute inset-y-0 z-(--layer-raised) hidden w-2 cursor-col-resize touch-none hover:bg-select-2 active:bg-select-3",
        SIDE_CLASS[handle.side],
        FROM_CLASS[handle.from],
        FOCUS_RING_INSET
      )
    )
    .onMount(mount);
