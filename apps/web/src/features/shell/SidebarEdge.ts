import { Option, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  FONT_SCALE_PROPERTY,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_PROPERTY,
} from "../../domain/ClientSettings.ts";
import { classNames } from "../../kit/Classes.ts";
import { edgeResizes, resizeHandle } from "../../kit/EdgeResize.ts";
import type { EdgeResized, ResizableEdge } from "../../kit/EdgeResize.ts";

export const MIN_MAIN_WIDTH = 320;

export const HIDE_BELOW_WIDTH = MIN_SIDEBAR_WIDTH / 2;

export const SIDEBAR_FRAME_SLOT = "sidebar-frame";

export const SHELL_WINDOW_SLOT = "shell-window";

export const SIDEBAR_RESIZE_LABEL = "Resize the thread list";

export const SIDEBAR_ROOM_CLASS = "md:max-w-[calc(100%_-_320px)]";

export const sidebarWidthClass = (hidden: boolean): string =>
  classNames(
    "md:w-[calc(var(--sidebar-width,256px)*var(--font-scale,1))]",
    hidden && "md:hidden"
  );

export interface SidebarResized {
  readonly width: number;
  readonly hidden: boolean;
}

export const savedSidebarWidth = (width: number): number =>
  Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));

export const clampedSidebarWidth = (
  wanted: number,
  room: number,
  scale: number
): number =>
  Math.round(
    Math.min(
      MAX_SIDEBAR_WIDTH * scale,
      Math.max(
        MIN_SIDEBAR_WIDTH * scale,
        Math.min(wanted, room - MIN_MAIN_WIDTH)
      )
    )
  );

const fontScaleOf = (node: HTMLElement): number => {
  const scale = Number(
    node.ownerDocument.documentElement.style.getPropertyValue(
      FONT_SCALE_PROPERTY
    )
  );

  return Number.isFinite(scale) && scale > 0 ? scale : 1;
};

const roomOf = (frame: HTMLElement): number =>
  frame.closest(`[data-slot="${SHELL_WINDOW_SLOT}"]`)?.clientWidth ??
  globalThis.innerWidth;

const frameOf = (handle: HTMLElement): Option.Option<HTMLElement> =>
  Option.fromNullOr(
    handle.closest<HTMLElement>(`[data-slot="${SIDEBAR_FRAME_SLOT}"]`)
  );

const hides = (resized: EdgeResized, scale: number): boolean =>
  resized.wanted < HIDE_BELOW_WIDTH * scale;

const showWidth = (frame: HTMLElement, width: number): void => {
  frame.style.setProperty(
    SIDEBAR_WIDTH_PROPERTY,
    `${String(Math.round(width / fontScaleOf(frame)))}px`
  );
};

const SIDEBAR_EDGE: ResizableEdge = {
  hostOf: frameOf,
  growsToward: "right",
  clamp: (wanted, frame) =>
    clampedSidebarWidth(wanted, roomOf(frame), fontScaleOf(frame)),
  show: (frame, resized) => {
    showWidth(frame, resized.width);
    if (hides(resized, fontScaleOf(frame))) {
      frame.dataset.hiding = "";
    } else {
      delete frame.dataset.hiding;
    }
  },
  settle: (frame, resized, startWidth) => {
    delete frame.dataset.hiding;

    if (hides(resized, fontScaleOf(frame))) {
      showWidth(frame, startWidth);
    }
  },
};

export const sidebarResizes = (
  handle: HTMLElement
): Stream.Stream<SidebarResized> =>
  edgeResizes(handle, SIDEBAR_EDGE).pipe(
    Stream.map((resized) => {
      const scale = fontScaleOf(handle);

      return {
        width: Math.round(resized.width / scale),
        hidden: hides(resized, scale),
      };
    })
  );

export const SidebarResize = Mount.makeStream(
  "SidebarResize",
  {},
  sidebarResizes
);

export const ThreadListEdgeMessage = UiSchema.TaggedEnum({
  Resized: { width: Schema.Finite, hidden: Schema.Boolean },
});

export const ThreadListEdgeEvents = UiSchema.TaggedEnum({
  Resized: { width: Schema.Finite, hidden: Schema.Boolean },
});

export const ThreadListEdge = Html.component({
  name: "ThreadListEdge",
  model: Schema.Struct({}),
  message: ThreadListEdgeMessage,
  events: ThreadListEdgeEvents,
}).make({
  init: () => ({}),
  update: {
    Resized: ($, { width, hidden }) =>
      $.emit(ThreadListEdgeEvents.Resized({ width, hidden })),
  },
  view: (h) =>
    resizeHandle(
      h,
      {
        label: SIDEBAR_RESIZE_LABEL,
        slot: "sidebar-resize",
        side: "right",
        from: "md",
      },
      SidebarResize().pipe(
        Mount.map(({ width, hidden }) =>
          ThreadListEdgeMessage.Resized({ width, hidden })
        )
      )
    ),
});
