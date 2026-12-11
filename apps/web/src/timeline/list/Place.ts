import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { Message } from "./Message.ts";
import type { Measurement } from "./Message.ts";
import { BrokenControl, JUMP_OFFSET_PX, Place } from "./Model.ts";

export const ROW_KEY = "virtual-list-item-key";

export const PROBE_KEY = "probe-key";

export const ROW_REVISION = "virtual-list-item-revision";

export const PROBE_REVISION = "probe-revision";

export const PROBE = "list-probe";

export const GAP = "list-gap";

export const END_SPACE = "list-end-space";

const END_THRESHOLD_PX = 1;

const SETTLE_MS = 150;

const SCROLL_KEYS: ReadonlySet<string> = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

const UP_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "PageUp", "Home"]);

const BOOKMARK_OFFSETS = [32, 48, 64];

const BOOKMARK_FRACTIONS = [0.25, 0.5, 0.75];

interface Anchor {
  readonly key: string;
  readonly offset: number;
}

interface Bookmark {
  readonly key: string;
  readonly character: number;
  readonly top: number;
}

const decodeOffset = Schema.decodeUnknownOption(Schema.FiniteFromString);

const decodeBroken = Schema.decodeUnknownOption(BrokenControl);

const initialAnchor = (scroller: HTMLElement): Option.Option<Anchor> =>
  Option.flatMap(Option.fromUndefinedOr(scroller.dataset.placeKey), (key) =>
    Option.map(decodeOffset(scroller.dataset.placeOffset), (offset) => ({
      key,
      offset,
    }))
  );

const isGap = (element: Element): boolean =>
  element instanceof HTMLElement && element.dataset.listGap !== undefined;

const keyOf = (element: Element): string =>
  element instanceof HTMLElement
    ? (element.dataset.virtualListItemKey ?? "")
    : "";

const revisionOf = (element: Element): string =>
  element instanceof HTMLElement
    ? (element.dataset.virtualListItemRevision ?? "")
    : "";

const characterAt = (
  row: Element,
  character: number
): Option.Option<{ node: Text; offset: number }> => {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let remaining = character;

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text) {
      if (remaining < node.length) {
        return Option.some({ node, offset: remaining });
      }

      remaining -= node.length;
    }
  }

  return Option.none();
};

const scrollsList = (
  target: EventTarget | null,
  scroller: HTMLElement,
  direction: number
): boolean => {
  if (
    !(target instanceof Element) ||
    !scroller.contains(target) ||
    direction === 0
  ) {
    return false;
  }

  for (
    let element: Element | null = target;
    element !== null && element !== scroller;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element);

    if (style.overflowY === "auto" || style.overflowY === "scroll") {
      const canScroll =
        direction < 0
          ? element.scrollTop > 0
          : element.scrollTop < element.scrollHeight - element.clientHeight;

      if (
        canScroll ||
        style.overscrollBehaviorY === "contain" ||
        style.overscrollBehaviorY === "none"
      ) {
        return false;
      }
    }
  }

  return true;
};

interface CaretRanges {
  readonly caretRangeFromPoint?: (x: number, y: number) => Range | null;
}

const caretAt = (x: number, y: number): Option.Option<Range> => {
  const ranges: CaretRanges = document;

  return Option.fromNullishOr(ranges.caretRangeFromPoint?.(x, y));
};

const glyphRect = (node: Text, offset: number): Option.Option<DOMRect> => {
  const range = document.createRange();

  range.setStart(node, offset);
  range.setEnd(node, offset + 1);

  const rect = range.getBoundingClientRect();

  return rect.width === 0 || rect.height === 0
    ? Option.none()
    : Option.some(rect);
};

const bind = (
  scroller: HTMLElement,
  emit: (message: Message) => void
): (() => void) => {
  let following = scroller.dataset.following === "true";
  let anchored = !following && scroller.dataset.anchored === "true";
  let pressed = false;
  let selected: ReadonlyArray<string> = [];
  let anchor = initialAnchor(scroller);
  let bookmark: Option.Option<Bookmark> = Option.none();
  let width = scroller.clientWidth;
  let height = scroller.clientHeight;
  let adjusted: Option.Option<number> = Option.none();
  let settle: ReturnType<typeof setTimeout> | undefined;
  let captureFrame = 0;

  const viewportTop = () =>
    scroller.getBoundingClientRect().top + scroller.clientTop;

  const distanceFromEnd = () =>
    scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;

  const drawnRows = () =>
    scroller.querySelectorAll<HTMLElement>(`:scope > [data-${ROW_KEY}]`);

  const gaps = () =>
    scroller.querySelectorAll<HTMLElement>(`:scope > [data-${GAP}]`);

  const rowByKey = (key: string): Option.Option<HTMLElement> =>
    Option.fromNullishOr(
      scroller.querySelector<HTMLElement>(
        `:scope > [data-${ROW_KEY}="${CSS.escape(key)}"]`
      )
    );

  const readAnchor = (): Option.Option<Anchor> => {
    const top = viewportTop();

    for (const row of drawnRows()) {
      const rect = row.getBoundingClientRect();

      if (rect.bottom > top + 1) {
        return Option.some({ key: keyOf(row), offset: rect.top - top });
      }
    }

    return Option.none();
  };

  const setTop = (value: number) => {
    scroller.scrollTop = value;
    adjusted = Option.some(scroller.scrollTop);
  };

  const shiftBy = (delta: number) => {
    if (Math.abs(delta) >= 0.5) {
      setTop(Math.round(scroller.scrollTop + delta));
    }
  };

  const pinToEnd = () => {
    if (distanceFromEnd() > 0.5) {
      setTop(scroller.scrollHeight);
    }
  };

  const restoreRow = () => {
    const found = Option.flatMap(anchor, (held) =>
      Option.map(rowByKey(held.key), (row) => ({ held, row }))
    );

    Option.match(found, {
      onNone: () => {
        anchor = readAnchor();
      },
      onSome: ({ held, row }) => {
        shiftBy(row.getBoundingClientRect().top - viewportTop() - held.offset);
      },
    });
  };

  const capture = (): Option.Option<Bookmark> => {
    const box = scroller.getBoundingClientRect();

    for (const offsetY of BOOKMARK_OFFSETS) {
      for (const fraction of BOOKMARK_FRACTIONS) {
        const caret = caretAt(
          box.left + box.width * fraction,
          box.top + offsetY
        );

        if (Option.isNone(caret)) {
          continue;
        }

        const range = caret.value;
        const node = range.startContainer;

        if (!(node instanceof Text) || node.length === 0) {
          continue;
        }

        const row = node.parentElement?.closest(`[data-${ROW_KEY}]`) ?? null;

        if (row === null || row.parentElement !== scroller) {
          continue;
        }

        const offset = Math.min(range.startOffset, node.length - 1);

        if (/\s/u.test(node.data[offset] ?? " ")) {
          continue;
        }

        const rect = glyphRect(node, offset);

        if (Option.isNone(rect)) {
          continue;
        }

        const prefix = document.createRange();

        prefix.selectNodeContents(row);
        prefix.setEnd(node, offset);

        return Option.some({
          key: keyOf(row),
          character: prefix.toString().length,
          top: rect.value.top - box.top,
        });
      }
    }

    return Option.none();
  };

  const restoreGlyph = (): boolean => {
    const top = Option.flatMap(bookmark, (held) =>
      Option.flatMap(rowByKey(held.key), (row) =>
        Option.flatMap(characterAt(row, held.character), ({ node, offset }) =>
          Option.map(glyphRect(node, offset), (rect) => ({
            held,
            top: rect.top - scroller.getBoundingClientRect().top,
          }))
        )
      )
    );

    return Option.match(top, {
      onNone: () => false,
      onSome: ({ held, top: now }) => {
        shiftBy(now - held.top);

        return true;
      },
    });
  };

  const scheduleCapture = () => {
    if (captureFrame === 0) {
      captureFrame = requestAnimationFrame(() => {
        captureFrame = 0;

        if (!following && scroller.clientWidth === width) {
          bookmark = capture();
        }
      });
    }
  };

  const broken = (): BrokenControl =>
    Option.getOrElse(
      decodeBroken(scroller.dataset.broken),
      () => "none" as const
    );

  const keep = (reflowed: boolean) => {
    if (following) {
      pinToEnd();

      return;
    }

    if (anchored && broken() !== "anchor") {
      restoreRow();

      return;
    }

    if (reflowed) {
      const control = broken();

      if (control !== "reflow" && (control === "bookmark" || !restoreGlyph())) {
        restoreRow();
      }

      anchor = readAnchor();

      return;
    }

    if (broken() === "anchor") {
      anchor = readAnchor();

      return;
    }

    restoreRow();
  };

  const placeNow = (): Place =>
    following
      ? Place.End()
      : Option.match(anchor, {
          onNone: () => Place.Row({ key: "", offset: 0 }),
          onSome: ({ key, offset }) =>
            anchored
              ? Place.Anchored({ key, offset })
              : Place.Row({ key, offset }),
        });

  const report = (byUser: boolean) => {
    emit(
      Message.Scrolled({
        scrollTop: scroller.scrollTop,
        viewportHeight: scroller.clientHeight,
        place: placeNow(),
        byUser,
      })
    );
  };

  const holdGesture = () => {
    clearTimeout(settle);
    settle = setTimeout(() => {
      emit(Message.SettledScroll());
    }, SETTLE_MS);
  };

  const onScroll = (event: Event) => {
    if (event.target !== scroller) {
      return;
    }

    const own = Option.exists(
      adjusted,
      (value) => Math.abs(scroller.scrollTop - value) < 1
    );

    adjusted = Option.none();

    if (!own && anchored && !pressed) {
      restoreRow();
      report(false);

      return;
    }

    if (!own) {
      anchored = false;

      if (following && scroller.clientHeight < height) {
        pinToEnd();
        report(false);

        return;
      }

      following = distanceFromEnd() <= END_THRESHOLD_PX;
      anchor = following ? Option.none() : readAnchor();
      scheduleCapture();
      holdGesture();
    }

    report(!own);
  };

  const canScrollUp = () =>
    scroller.scrollHeight > scroller.clientHeight + 1 && scroller.scrollTop > 0;

  const onInput = (up: boolean) => {
    if (up && following && (canScrollUp() || broken() === "wheel")) {
      following = false;
      anchor = readAnchor();
    }

    if (up) {
      anchored = false;
    }

    holdGesture();
    report(true);
  };

  const hears = (target: EventTarget | null, direction: number): boolean =>
    broken() === "wheel" || scrollsList(target, scroller, direction);

  const onWheel = (event: WheelEvent) => {
    const direction = Math.sign(event.deltaY);

    if (!event.ctrlKey && hears(event.target, direction)) {
      onInput(direction < 0);
    }
  };

  const onKey = (event: KeyboardEvent) => {
    if (SCROLL_KEYS.has(event.key)) {
      const up = UP_KEYS.has(event.key);

      if (hears(event.target, up ? -1 : 1)) {
        onInput(up);
      }
    }
  };

  const onTouch = () => {
    onInput(false);
  };

  const onPointer = (event: PointerEvent) => {
    pressed = true;

    if (event.target === scroller) {
      onInput(false);
    }
  };

  const onRelease = () => {
    pressed = false;
  };

  const selectedKeys = (): ReadonlyArray<string> =>
    Option.match(
      Option.filter(
        Option.fromNullishOr(document.getSelection()),
        (selection) => !selection.isCollapsed && selection.rangeCount > 0
      ),
      {
        onNone: () => [],
        onSome: (selection) => {
          const range = selection.getRangeAt(0);

          return range.intersectsNode(scroller)
            ? [...drawnRows()]
                .filter((row) => range.intersectsNode(row))
                .map(keyOf)
            : [];
        },
      }
    );

  const onSelection = () => {
    const keys = selectedKeys();

    if (
      keys.length !== selected.length ||
      keys.some((key, index) => key !== selected[index])
    ) {
      selected = keys;
      emit(Message.Selected({ keys }));
    }
  };

  const measureOffScreen = () => {
    const probe = scroller.querySelector(`:scope > [data-${PROBE}]`);

    if (probe === null || probe.childElementCount === 0) {
      return;
    }

    const rows = [...probe.children].flatMap((row) =>
      row instanceof HTMLElement && row.dataset.probeKey !== undefined
        ? [
            {
              key: row.dataset.probeKey,
              revision: row.dataset.probeRevision ?? "",
              height: row.getBoundingClientRect().height,
            },
          ]
        : []
    );

    emit(
      Message.MeasuredRows({
        width: scroller.clientWidth,
        rows,
        offScreen: true,
      })
    );
  };

  const observed = new Set<Element>();

  const resized = (): boolean => {
    const nextWidth = scroller.clientWidth;
    const nextHeight = scroller.clientHeight;

    if (nextWidth === 0 || (nextWidth === width && nextHeight === height)) {
      return false;
    }

    const reflowed = nextWidth !== width;

    width = nextWidth;
    height = nextHeight;
    emit(Message.Resized({ width: nextWidth, height: nextHeight }));

    return reflowed;
  };

  const resize = new ResizeObserver((entries) => {
    let reflowed = false;
    const rows: Array<Measurement> = [];

    for (const entry of entries) {
      if (entry.target === scroller) {
        reflowed ||= resized();
      } else if (
        entry.target.isConnected &&
        observed.has(entry.target) &&
        !isGap(entry.target)
      ) {
        rows.push({
          key: keyOf(entry.target),
          revision: revisionOf(entry.target),
          height: entry.target.getBoundingClientRect().height,
        });
      }
    }

    keep(reflowed);

    if (rows.length > 0) {
      emit(Message.MeasuredRows({ width, rows, offScreen: false }));
    }
  });

  const observeRows = () => {
    const current = new Set<Element>([...drawnRows(), ...gaps()]);

    for (const row of observed) {
      if (!current.has(row)) {
        resize.unobserve(row);
        observed.delete(row);
      }
    }

    for (const row of current) {
      if (!observed.has(row)) {
        resize.observe(row);
        observed.add(row);
      }
    }
  };

  const jumpTo = (key: string) => {
    following = false;
    anchored = scroller.dataset.anchored === "true";
    anchor = Option.some({ key, offset: JUMP_OFFSET_PX });
  };

  const rekey = (): boolean => {
    const { placeKey } = scroller.dataset;

    if (
      !anchored ||
      placeKey === undefined ||
      Option.exists(anchor, (held) => held.key === placeKey)
    ) {
      return false;
    }

    anchor = Option.some({ key: placeKey, offset: JUMP_OFFSET_PX });

    return true;
  };

  const handOver = (): boolean => {
    if (scroller.dataset.following !== "true" || following) {
      return false;
    }

    following = true;
    anchored = false;
    anchor = Option.none();

    return true;
  };

  const followPlace = (
    changed: ReadonlySet<string>
  ): { readonly placed: boolean; readonly reports: boolean } => {
    const { jumpKey } = scroller.dataset;
    const jumped = changed.has("data-jump-seq") && jumpKey !== undefined;

    if (jumped) {
      jumpTo(jumpKey);
    }

    const moves = !jumped && changed.has("data-place-key") && rekey();
    const handedOver = changed.has("data-following") && handOver();

    return {
      placed: jumped || moves || handedOver,
      reports: moves || handedOver,
    };
  };

  const mutations = new MutationObserver((records) => {
    let rowsChanged = false;
    let probeChanged = false;
    let moved = false;
    const changed = new Set<string>();

    for (const record of records) {
      if (record.type === "attributes") {
        if (record.target === scroller) {
          changed.add(record.attributeName ?? "");

          continue;
        }

        moved = true;
      } else if (record.target === scroller) {
        rowsChanged = true;
        moved = true;
        probeChanged ||= [...record.addedNodes].some(
          (node) =>
            node instanceof HTMLElement && node.dataset.listProbe !== undefined
        );
      } else {
        moved = true;

        if (
          record.target instanceof HTMLElement &&
          record.target.dataset.listProbe !== undefined
        ) {
          probeChanged = true;
        }
      }
    }

    const { placed, reports } = followPlace(changed);

    if (rowsChanged) {
      observeRows();
    }

    if (probeChanged) {
      measureOffScreen();
    }

    if (moved || placed) {
      keep(false);
    }

    if (reports) {
      report(false);
    }
  });

  const onWindowResize = () => {
    if (resized()) {
      keep(true);
    }
  };

  const onFonts = () => {
    emit(Message.InvalidatedHeights());
    keep(true);
  };

  mutations.observe(scroller, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  resize.observe(scroller);
  scroller.addEventListener("scroll", onScroll, { passive: true });
  scroller.addEventListener("wheel", onWheel, { passive: true });
  scroller.addEventListener("touchstart", onTouch, { passive: true });
  scroller.addEventListener("touchmove", onTouch, { passive: true });
  scroller.addEventListener("pointerdown", onPointer, { passive: true });
  scroller.addEventListener("keydown", onKey);
  window.addEventListener("pointerup", onRelease);
  window.addEventListener("pointercancel", onRelease);
  document.addEventListener("selectionchange", onSelection);
  document.fonts.addEventListener("loadingdone", onFonts);
  window.addEventListener("resize", onWindowResize);
  observeRows();
  measureOffScreen();

  if (following) {
    pinToEnd();
  } else {
    restoreRow();
  }

  emit(Message.Resized({ width, height }));
  emit(Message.SettledScroll());

  if (!following) {
    scheduleCapture();
  }

  return () => {
    mutations.disconnect();
    resize.disconnect();
    scroller.removeEventListener("scroll", onScroll);
    scroller.removeEventListener("wheel", onWheel);
    scroller.removeEventListener("touchstart", onTouch);
    scroller.removeEventListener("touchmove", onTouch);
    scroller.removeEventListener("pointerdown", onPointer);
    scroller.removeEventListener("keydown", onKey);
    window.removeEventListener("pointerup", onRelease);
    window.removeEventListener("pointercancel", onRelease);
    document.removeEventListener("selectionchange", onSelection);
    document.fonts.removeEventListener("loadingdone", onFonts);
    window.removeEventListener("resize", onWindowResize);
    clearTimeout(settle);
    cancelAnimationFrame(captureFrame);
  };
};

export const ObserveList = Mount.makeStream(
  "ObserveMeasuredList",
  { args: { id: Schema.String } },
  (scroller: HTMLElement) =>
    Stream.callback<Message>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          bind(scroller, (message) => {
            Queue.offerUnsafe(queue, message);
          })
        ),
        (release) => Effect.sync(release)
      )
    )
);
