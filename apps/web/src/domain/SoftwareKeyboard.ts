import { Context, Option, Stream } from "effect";

export const KEYBOARD_THRESHOLD = 150;

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

export interface KeyboardWatch {
  readonly open: boolean;
  readonly last: ViewportSize;
}

export const keyboardAtMount = (
  viewport: ViewportSize,
  innerHeight: number
): KeyboardWatch => ({
  open: innerHeight - viewport.height * viewport.scale > KEYBOARD_THRESHOLD,
  last: viewport,
});

export const keyboardAfterResize = (
  watch: KeyboardWatch,
  viewport: ViewportSize,
  innerHeight: number
): KeyboardWatch => {
  const fillsWindow =
    Math.abs(viewport.height - innerHeight / viewport.scale) <= 1;
  const shrankBy = (watch.last.height - viewport.height) * viewport.scale;
  const keyboardRose =
    watch.last.width === viewport.width && shrankBy > KEYBOARD_THRESHOLD;

  return {
    open: !fillsWindow && (watch.open || keyboardRose),
    last: viewport,
  };
};

export const isSoftwareEnter = (keyboardOpen: boolean, code: string): boolean =>
  keyboardOpen || code === "";

export interface ViewportTarget extends Stream.EventListener, ViewportSize {}

export interface ViewportWindow {
  readonly innerHeight: number;
}

const sizeOf = (viewport: ViewportSize): ViewportSize => ({
  width: Math.round(viewport.width),
  height: Math.round(viewport.height),
  scale: viewport.scale,
});

export const watchViewport = (
  viewport: ViewportTarget,
  window: ViewportWindow
): Stream.Stream<boolean> =>
  Stream.fromEventListener(viewport, "resize").pipe(
    Stream.scan(
      () => keyboardAtMount(sizeOf(viewport), window.innerHeight),
      (watch) =>
        keyboardAfterResize(watch, sizeOf(viewport), window.innerHeight)
    ),
    Stream.map((watch) => watch.open),
    Stream.changes
  );

export const SoftwareKeyboard = Context.Reference<Stream.Stream<boolean>>(
  "cairn/web/domain/SoftwareKeyboard",
  {
    defaultValue: () =>
      Option.match(Option.fromNullishOr(globalThis.visualViewport), {
        onNone: () => Stream.never,
        onSome: (viewport) => watchViewport(viewport, globalThis),
      }),
  }
);
