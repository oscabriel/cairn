import { Effect, Option, Predicate, Queue, Stream } from "effect";

const KEYBOARD_THRESHOLD_PX = 150;

interface VirtualKeyboard extends EventTarget {
  readonly boundingRect: { readonly height: number };
  readonly overlaysContent: boolean;
}

const virtualKeyboard = (): Option.Option<VirtualKeyboard> => {
  const candidate: unknown =
    "virtualKeyboard" in navigator ? navigator.virtualKeyboard : undefined;

  return Predicate.hasProperty(candidate, "boundingRect") &&
    Predicate.hasProperty(candidate, "overlaysContent") &&
    candidate instanceof EventTarget
    ? Option.some(
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        candidate as VirtualKeyboard
      )
    : Option.none();
};

const snapshot = (viewport: VisualViewport) => ({
  width: Math.round(viewport.width),
  height: Math.round(viewport.height),
  scale: viewport.scale,
});

export const softwareKeyboardChanges: Stream.Stream<boolean> =
  Stream.callback<boolean>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const desktop = matchMedia("(pointer: fine)").matches;
        const viewport = desktop ? null : globalThis.visualViewport;
        const keyboard = desktop ? Option.none() : virtualKeyboard();
        let viewportOpen = false;
        let previous = viewport === null ? null : snapshot(viewport);
        let lastReported: boolean | null = null;

        const current = (): boolean =>
          Option.match(
            Option.filter(
              keyboard,
              (api) => api.overlaysContent || api.boundingRect.height > 0
            ),
            {
              onNone: () => viewportOpen,
              onSome: (api) => api.boundingRect.height > 0,
            }
          );

        const report = () => {
          const open = current();

          if (open !== lastReported) {
            lastReported = open;
            Queue.offerUnsafe(queue, open);
          }
        };

        const onViewportResize = () => {
          if (viewport === null) {
            return;
          }

          const now = snapshot(viewport);

          const shrunk =
            previous === null ? 0 : (previous.height - now.height) * now.scale;

          if (Math.abs(now.height - innerHeight / now.scale) <= 1) {
            viewportOpen = false;
          } else if (
            !viewportOpen &&
            previous?.width === now.width &&
            shrunk > KEYBOARD_THRESHOLD_PX
          ) {
            viewportOpen = true;
          }

          previous = now;
          report();
        };

        if (viewport !== null) {
          viewportOpen =
            innerHeight - viewport.height * viewport.scale >
            KEYBOARD_THRESHOLD_PX;
          viewport.addEventListener("resize", onViewportResize);
        }

        Option.map(keyboard, (api) => {
          api.addEventListener("geometrychange", report);
        });

        if (!desktop) {
          report();
        }

        return { viewport, keyboard, onViewportResize, report };
      }),
      (listeners) =>
        Effect.sync(() => {
          listeners.viewport?.removeEventListener(
            "resize",
            listeners.onViewportResize
          );
          Option.map(listeners.keyboard, (api) => {
            api.removeEventListener("geometrychange", listeners.report);
          });
        })
    ).pipe(Effect.flatMap(() => Effect.never))
  );
