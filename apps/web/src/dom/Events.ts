import { Effect, Option, Queue, Stream } from "effect";

interface TypedEventTarget<Map> {
  addEventListener<K extends keyof Map & string>(
    type: K,
    listener: (event: Map[K]) => void,
    options?: AddEventListenerOptions | boolean
  ): void;
  removeEventListener<K extends keyof Map & string>(
    type: K,
    listener: (event: Map[K]) => void,
    options?: EventListenerOptions | boolean
  ): void;
}

type EventMapFor<T> = T extends Window
  ? WindowEventMap
  : T extends Document
    ? DocumentEventMap
    : T extends VisualViewport
      ? VisualViewportEventMap
      : T extends ServiceWorkerContainer
        ? ServiceWorkerContainerEventMap
        : T extends HTMLElement
          ? HTMLElementEventMap
          : never;

const subscribeTarget = <T, K extends keyof EventMapFor<T> & string, A>(
  target: T & TypedEventTarget<EventMapFor<T>>,
  type: K,
  capture: boolean,
  preventDefault: boolean,
  filterMapEvent: (event: EventMapFor<T>[K]) => Option.Option<A>
): Stream.Stream<A> =>
  Stream.callback<A>((queue) => {
    const listener = (event: EventMapFor<T>[K]) => {
      const mapped = filterMapEvent(event);

      if (Option.isSome(mapped)) {
        if (preventDefault && event instanceof Event) {
          event.preventDefault();
        }

        Queue.offerUnsafe(queue, mapped.value);
      }
    };

    return Effect.acquireRelease(
      Effect.sync(() => {
        target.addEventListener(type, listener, { capture });

        return listener;
      }),
      (attached) =>
        Effect.sync(() => {
          target.removeEventListener(type, attached, { capture });
        })
    );
  });

export const streamFromEventFilterMap = <
  T extends
    | Window
    | Document
    | VisualViewport
    | ServiceWorkerContainer
    | HTMLElement,
  K extends keyof EventMapFor<T> & string,
  A,
>(options: {
  readonly target: T;
  readonly type: K;
  readonly capture?: boolean;
  readonly filterMapEvent: (event: EventMapFor<T>[K]) => Option.Option<A>;
}): Stream.Stream<A> =>
  subscribeTarget(
    options.target,
    options.type,
    options.capture ?? false,
    false,
    options.filterMapEvent
  );

export const streamFromEventFilterMapPreventDefault = <
  T extends
    | Window
    | Document
    | VisualViewport
    | ServiceWorkerContainer
    | HTMLElement,
  K extends keyof EventMapFor<T> & string,
  A,
>(options: {
  readonly target: T;
  readonly type: K;
  readonly capture?: boolean;
  readonly filterMapEvent: (event: EventMapFor<T>[K]) => Option.Option<A>;
}): Stream.Stream<A> =>
  subscribeTarget(
    options.target,
    options.type,
    options.capture ?? false,
    true,
    options.filterMapEvent
  );

export const focusSelector = (selector: string): Effect.Effect<void> =>
  Effect.sync(() => {
    const element = document.querySelector(selector);

    if (element instanceof HTMLElement) {
      element.focus();
    }
  });

const DEFAULT_SCROLL_INTO_VIEW: ScrollIntoViewOptions = { block: "start" };

export const scrollIntoViewSelector = (
  selector: string,
  options: ScrollIntoViewOptions = DEFAULT_SCROLL_INTO_VIEW
): Effect.Effect<void> =>
  Effect.sync(() => {
    const element = document.querySelector(selector);

    if (element instanceof Element) {
      element.scrollIntoView(options);
    }
  });
