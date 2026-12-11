import { Context, Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { DiffLayout } from "../../../domain/ClientSettings.ts";

export const DIFF_LAYOUT_ATTRIBUTE = "data-diff-layout";

export const SPLIT_MIN_WIDTH = 640;

const isDiffLayout = Schema.is(DiffLayout);

export const watchDiffLayout = (root: HTMLElement): Stream.Stream<DiffLayout> =>
  Stream.callback<DiffLayout>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const read = () => {
          const value = root.getAttribute(DIFF_LAYOUT_ATTRIBUTE);

          Queue.offerUnsafe(queue, isDiffLayout(value) ? value : "unified");
        };
        const watch = new MutationObserver(read);

        watch.observe(root, {
          attributes: true,
          attributeFilter: [DIFF_LAYOUT_ATTRIBUTE],
        });
        read();

        return watch;
      }),
      (watch) =>
        Effect.sync(() => {
          watch.disconnect();
        })
    )
  ).pipe(Stream.changes);

export const DiffLayoutSetting = Context.Reference<Stream.Stream<DiffLayout>>(
  "cairn/web/features/thread/changes/DiffLayoutSetting",
  { defaultValue: () => watchDiffLayout(document.documentElement) }
);

export const observeWidth = (node: HTMLElement): Stream.Stream<number> =>
  Stream.callback<number>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new ResizeObserver((entries) => {
          for (const entry of entries) {
            Queue.offerUnsafe(queue, Math.round(entry.contentRect.width));
          }
        });

        observer.observe(node);

        return observer;
      }),
      (observer) =>
        Effect.sync(() => {
          observer.disconnect();
        })
    )
  );

export const roomyFor = (width: number): boolean => width >= SPLIT_MIN_WIDTH;

export const ChangesRoom = Mount.makeStream(
  "ChangesRoom",
  {},
  (node: HTMLElement) =>
    observeWidth(node).pipe(Stream.map(roomyFor), Stream.changes)
);

export const shownLayout = (setting: DiffLayout, roomy: boolean): DiffLayout =>
  setting === "split" && roomy ? "split" : "unified";
