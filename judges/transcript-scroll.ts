// The transcript's scroll judge (plan 3C, D26): the real transcript submodel over a 2,100-row
// synthetic thread with a streaming tail, in Chromium, sampled once per animation frame.
//
//   node judges/transcript-scroll.ts [--seconds 6] [--headed]
//     [--broken estimate|reflow|bookmark|anchor|extend|wheel]
//
// It starts the web client's Vite server on an ephemeral loopback port and opens the transcript
// harness (apps/web/src/timeline/harness), which has no brain. `--broken` turns on one of the
// harness's broken controls, to show the check it names fails without what it guards. Checks, in
// order:
//   follow     while replies stream at the end (growing, then committing and starting the next),
//              every frame ends within 1 px of the bottom;
//   nested-wheel  a wheel up over a scrollable box inside the last row, which the box takes, keeps
//              the list following: once replies stream again, every frame ends within 1 px of the
//              bottom and the pill stays hidden (`--broken wheel`, which stops following on any
//              wheel up, as t3code did before #5566, fails it);
//   scroll-up  a wheel up stops following: the pill shows and, while the reply keeps streaming, no
//              frame changes the first visible row or moves it more than 1 px (`scrollTop` changes,
//              the list holding the reader as a commit moves a parked row, are reported);
//   expand     opening a turn fold, then the output of the tool row it revealed, moves no frame's
//              `scrollTop` or the clicked control;
//   pill       the pill brings the list back to its end, which it follows again;
//   switch     thread A's first visible row and its offset come back after showing thread B;
//   range      on a fresh load, a 40-tick wheel gesture up from the end over settled history, then
//              one back down: the scroll range (`scrollHeight - clientHeight`) moves at most 1 px
//              from frame to frame, and neither `scrollTop` nor the rows on screen move against
//              the gesture by more than 1 px (`--broken estimate` fails it);
//   reflow     a glyph near the top of the viewport, bookmarked with `caretRangeFromPoint` as a
//              row and a character offset in it, is back within 3 px of its place once the
//              viewport goes from 1,440 px wide to 900, back, to 390 and back (`--broken reflow`
//              fails it, and so does `--broken bookmark`, which keeps only the first visible row
//              and its offset); each step also reports whether that coarser place held within 1 px;
//   insert-above  a turn inserted a few rows above the first visible row, as an escalated
//              question's card lands, changes the first visible row in no frame and moves it by
//              more than 1 px (whole-px `scrollTop`) in none, and the list made room above
//              (`--broken anchor` fails it);
//   arrive     a checkpoint landing late for a settled turn above the reader, so that turn's answer
//              grows its changed-files card, likewise moves nothing on screen (`--broken anchor`);
//   insert-far, arrive-far  the same changes far enough above that the rows they touch are parked,
//              measured off-screen before they take room, likewise move nothing on screen;
//   remove-far  a parked turn far above taken out, which only shrinks a gap, likewise moves
//              nothing on screen (`--broken anchor` fails it);
//   extend     on a fresh load at 1,440 px wide and at 390, a wheel up to the top of the measured
//              range, then a pause while the list measures more history and it joins above the
//              reader: the range grows by at least a viewport, and no frame changes the first
//              visible row or moves it more than 1 px (`--broken extend`, which windows the rows around the scroll
//              position the list last saw rather than the reader's row, fails it);
//   range-after-reflow  a fresh load at 1,440 px, 1,600 px up into history, then the viewport
//              narrowed to 390 and, 400 ms on, the range gesture up: the range holds as in `range`.
//              The same gesture started at once after the width change is reported, not checked:
//              stale rows above the reader are corrected as they are drawn in the first frames
//              (ADR 0041 records the window as a measured cost);
//   probe-click  a fresh load at 1,440 px, 1,600 px up, the viewport narrowed to 1,000 so stale rows
//              are drawn in the off-screen measuring box, and a 900 px scroll up the frame after it
//              draws: the rows it held come into the list as it goes, and none loses a click
//              listener while it stays, and a fold among them opens on a click (a row and its
//              off-screen copy sharing one memoized vnode fails it).
// It also reports the document's element count once the fresh load settled, and after the range
// gesture. Prints one JSON line and exits 0 when every check passed, apart from the known failures
// in `KNOWN_FAILING`, which it reports without failing on; a known failure that passes fails the
// run, so the change that fixes one removes it from the set.
//
// The range and reflow checks are ported from github.com/hardbeat920/monocode,
// tests/browser/transcript-scroll.spec.ts ("scrolling settled history keeps the scroll range
// fixed") and tests/browser/readerAnchor.ts, at 26465c620977f3951d0a532a0f7db32c3c179007.
// Changed: rows on screen are checked for reversal besides `scrollTop`, the gesture also runs back
// down, the bookmark names a list row rather than a reply, and the width steps are this judge's.
//
// MIT License. Copyright (c) 2026 Nick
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

/* oxlint-disable no-await-in-loop -- a judge drives one browser step after another, on purpose */
import { once } from "node:events";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { Option, Predicate, Schema } from "effect";
import { createServer as createViteServer } from "vite";

import { BrokenControl } from "../apps/web/src/timeline/list/Model.ts";
import { chromium } from "./lib/Browser.ts";
import type { Page } from "./lib/Browser.ts";
import { recordOnExit } from "./lib/Record.ts";

recordOnExit(import.meta);

const { values } = parseArgs({
  options: {
    seconds: { type: "string", default: "6" },
    headed: { type: "boolean", default: false },
    broken: { type: "string", default: "" },
  },
});

/** The transcript the harness draws: the app's (look track L7; the only one since plan 7A). */
const UI = "next";

/** The harness's broken controls; any other `--broken` would run the healthy list unnoticed. */
const BROKEN_CONTROLS: ReadonlyArray<string> = BrokenControl.literals.filter(
  (control) => control !== "none"
);

if (values.broken !== "" && !BROKEN_CONTROLS.includes(values.broken)) {
  process.stderr.write(
    `judges/transcript-scroll.ts: --broken must be one of ${BROKEN_CONTROLS.join(", ")}; got ${JSON.stringify(values.broken)}.\n`
  );
  process.exit(2);
}

const SECONDS = Number(values.seconds);

const LOOPBACK = "127.0.0.1";

const root = path.resolve(import.meta.dirname, "..");

const SCROLLER = '[data-testid="timeline-scroll"]';

/**
 * Checks that fail on the real transcript today. Empty since the measured list (ADR 0041) fixed
 * stage 2.2's `range` and `reflow` findings (`docs/phase-2/backlog.md`).
 */
const KNOWN_FAILING: ReadonlySet<string> = new Set();

/** The longest main-thread task the follow phase allows, in ms: three frames at 60 Hz. */
const LONG_TASK_MAX_MS = 50;

/**
 * The most long-task time the follow phase allows per six seconds, in ms. Highlighting the growing
 * fence on every frame cost about 1,400; plain until it closes, then sliced, it costs 0 on a quiet
 * machine, and this leaves room for three tasks at the limit.
 */
const LONG_TASK_TOTAL_MS = 150;

/** The range gesture, as MonoCode's: 40 wheel ticks of 160 px, each two frames after the last. */
const GESTURE_TICKS = 40;

const GESTURE_TICK_PX = 160;

/** How far the gesture must carry the list, so a list that hardly moved cannot pass. */
const GESTURE_MIN_TRAVEL_PX = 3000;

/** The widths the reflow check takes the viewport through, in order, from 1,440. */
const REFLOW_WIDTHS = [900, 1440, 390, 1440];

const VIEWPORT = { width: 1440, height: 900 };

/** How far the bookmarked glyph may settle from its place after a width change (MonoCode's 3). */
const REFLOW_TOLERANCE_PX = 3;

/** How long the reflow check watches the glyph after each width change; its last frame counts. */
const REFLOW_SETTLE_MS = 1500;

/** How long the insert-above and arrive checks watch the screen after their change. */
const LAND_WATCH_MS = 1500;

/** How far the list must have scrolled to make room above, so a change that missed cannot pass. */
const LAND_MIN_SHIFT_PX = 20;

/** The widths the extend check runs at: the desktop's and the phone's. */
const EXTEND_WIDTHS = [1440, 390];

/** The extend check's wheel ticks up to the range's top, and the most it takes, as a ceiling. */
const EXTEND_TICK_PX = 400;

const EXTEND_MAX_TICKS = 600;

/** How long the extend check watches while history joins above the paused reader. */
const EXTEND_WATCH_MS = 4000;

// Runs in the page before the app: per-frame sampling, the long-task log, and probes. A string, so
// the page's globals stay out of this file's types; what comes back is decoded below.
const PAGE_SCRIPT = `
window.__longTasks = [];
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) window.__longTasks.push(entry.duration);
}).observe({ type: "longtask", buffered: true });
window.__takeLongTasks = () => window.__longTasks.splice(0);
window.__pill = () =>
  document.querySelector('[data-testid="scroll-to-end"]')?.dataset.visible === "true";
window.__streamedCode = () =>
  [...document.querySelectorAll('[data-streaming] [data-slot="code-block"] code')].map(
    (code) => code.dataset.highlighted === "true"
  );
window.__nodes = () => document.getElementsByTagName("*").length;
window.__landed = () =>
  Number(document.querySelector('[data-testid="landed"]')?.dataset.count ?? 0);
window.__rows = () =>
  Number(document.querySelector(${JSON.stringify(SCROLLER)})?.querySelector("[aria-setsize]")?.getAttribute("aria-setsize") ?? 0);
window.__markVisible = (selector, name) => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  if (scroller === null) return false;
  const box = scroller.getBoundingClientRect();
  // Rows drawn off-screen to be measured are hidden copies with the same hooks: not those.
  const found = [...scroller.querySelectorAll(selector)].find((candidate) => {
    if (candidate.closest("[data-list-probe]") !== null) return false;
    const rect = candidate.getBoundingClientRect();
    return rect.top > box.top + 40 && rect.bottom < box.bottom - 120;
  });
  if (found !== undefined) found.dataset.probe = name;
  return found !== undefined;
};
window.__sample = (duration, probe) => new Promise((resolve) => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  const frames = [];
  const end = performance.now() + duration;
  const read = () => {
    if (scroller === null) return { scrollTop: 0, distance: 0, firstKey: "", firstOffset: 0, probe: 0 };
    const top = scroller.getBoundingClientRect().top;
    const rows = [...scroller.querySelectorAll("[data-virtual-list-item-key]")];
    const first = rows.find((row) => row.getBoundingClientRect().bottom > top + 1);
    const probed = probe === "" ? null : document.querySelector('[data-probe="' + probe + '"]');
    return {
      scrollTop: scroller.scrollTop,
      distance: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
      firstKey: first?.dataset.virtualListItemKey ?? "",
      firstOffset: first === undefined ? 0 : first.getBoundingClientRect().top - top,
      probe: probed === null ? 0 : probed.getBoundingClientRect().top,
    };
  };
  const step = () => {
    frames.push(read());
    if (performance.now() < end) requestAnimationFrame(step);
    else resolve(frames);
  };
  requestAnimationFrame(step);
});
// A box that scrolls on its own, 1,000 px down its content, at the bottom of the last drawn row.
window.__nest = () => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  const rows = scroller === null ? [] : [...scroller.querySelectorAll(":scope > [data-virtual-list-item-key]")];
  const row = rows.at(-1);
  if (row === undefined) return false;
  const box = document.createElement("div");
  box.dataset.judgeNested = "true";
  box.style.cssText = "height: 200px; overflow-y: auto;";
  const content = document.createElement("div");
  content.style.height = "2000px";
  box.append(content);
  row.append(box);
  box.scrollTop = 1000;
  return true;
};
window.__nested = () => {
  const box = document.querySelector("[data-judge-nested]");
  return box === null ? -1 : box.scrollTop;
};
window.__unnest = () => {
  document.querySelector("[data-judge-nested]")?.remove();
  return true;
};
// Listener removals on elements that stay in the list: a row whose off-screen copy shared its
// vnode lost its listeners when the measuring box went (the probe-click check). Removals from
// elements on their way out are not counted, as those leave the document.
window.__removals = [];
window.__watchRemovals = false;
const removeListener = EventTarget.prototype.removeEventListener;
EventTarget.prototype.removeEventListener = function (type, ...rest) {
  if (window.__watchRemovals && this instanceof Element && type === "click") {
    window.__removals.push(this);
  }
  return removeListener.call(this, type, ...rest);
};
window.__liveRemovals = () => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  return window.__removals.filter(
    (element) =>
      element.isConnected &&
      scroller !== null &&
      scroller.contains(element) &&
      element.closest("[data-list-probe]") === null
  ).length;
};
// Once the measuring box next draws, the frame after it a scroll of 900 px up: a gesture that
// starts while rows sit in the box, so the next render draws them in the list as the box goes.
window.__armProbeScroll = () => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  window.__probed = [];
  window.__probeScrolled = false;
  window.__removals = [];
  window.__watchRemovals = true;
  if (scroller === null) return false;
  const startWidth = scroller.clientWidth;
  const observer = new MutationObserver(() => {
    if (scroller.clientWidth === startWidth) return;
    const box = scroller.querySelector(":scope > [data-list-probe]");
    if (box === null || box.children.length === 0) return;
    observer.disconnect();
    requestAnimationFrame(() => {
      const current = scroller.querySelector(":scope > [data-list-probe]") ?? box;
      window.__probed = [...current.children].map((row) => row.dataset.probeKey ?? "");
      scroller.scrollTop -= 900;
      // A reader's scroll is heard at the frame's start, before the observers that keep the place
      // run; one set from here would be heard a frame late, after they put it back.
      scroller.dispatchEvent(new Event("scroll"));
      window.__probeScrolled = true;
    });
  });
  observer.observe(scroller, { childList: true, subtree: true });
  return true;
};
// A closed turn fold drawn in the list whose row was in the measuring box at the scroll, marked
// and brought to the middle of the viewport (its element stays: it is drawn either way).
window.__markProbedFold = () => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  if (scroller === null) return "";
  const probed = new Set(window.__probed ?? []);
  const fold = [...scroller.querySelectorAll(':scope > [data-virtual-list-item-key] [data-testid="turn-fold"]')].find(
    (candidate) =>
      probed.has(candidate.closest("[data-virtual-list-item-key]")?.dataset.virtualListItemKey ?? "") &&
      candidate.getAttribute("aria-expanded") === "false"
  );
  if (fold === undefined) return "";
  fold.dataset.probe = "probed-fold";
  fold.scrollIntoView({ block: "center" });
  return fold.closest("[data-virtual-list-item-key]")?.dataset.virtualListItemKey ?? "";
};
window.__twoFrames = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
window.__rest = () => new Promise((resolve) => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  let last = scroller?.scrollTop ?? 0;
  const check = () => setTimeout(() => {
    const now = scroller?.scrollTop ?? 0;
    if (now === last) resolve(true);
    else { last = now; check(); }
  }, 150);
  check();
});
window.__startTrace = () => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  const frames = [];
  let frame = 0;
  const read = () => {
    if (scroller === null) return;
    const box = scroller.getBoundingClientRect();
    const rows = [...scroller.querySelectorAll("[data-virtual-list-item-key]")]
      .map((row) => ({
        key: row.dataset.virtualListItemKey ?? "",
        rect: row.getBoundingClientRect(),
      }))
      .filter(({ rect }) => rect.bottom > box.top && rect.top < box.bottom)
      .map(({ key, rect }) => ({ key, top: rect.top - box.top }));
    frames.push({
      scrollTop: scroller.scrollTop,
      range: scroller.scrollHeight - scroller.clientHeight,
      rows,
    });
  };
  const step = () => {
    read();
    frame = requestAnimationFrame(step);
  };
  read();
  frame = requestAnimationFrame(step);
  window.__stopTrace = () => {
    cancelAnimationFrame(frame);
    return frames;
  };
};
// MonoCode's reader anchor: a visible glyph, not a scroll offset or a node boundary.
window.__bookmark = () => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  if (scroller === null) return null;
  const box = scroller.getBoundingClientRect();
  for (const offsetY of [32, 48, 64]) {
    for (const fraction of [0.25, 0.5, 0.75]) {
      const x = box.left + box.width * fraction;
      const range = document.caretRangeFromPoint(x, box.top + offsetY);
      if (range === null || range.startContainer.nodeType !== Node.TEXT_NODE) continue;
      const node = range.startContainer;
      const row = node.parentElement?.closest("[data-virtual-list-item-key]");
      if (row == null || !scroller.contains(row) || node.length === 0) continue;
      const offset = Math.min(range.startOffset, node.length - 1);
      if (/\\s/u.test(node.data[offset])) continue;
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const prefix = document.createRange();
      prefix.selectNodeContents(row);
      prefix.setEnd(node, offset);
      return {
        key: row.dataset.virtualListItemKey,
        character: prefix.toString().length,
        glyph: node.data[offset],
        top: rect.top - box.top,
      };
    }
  }
  return null;
};
window.__bookmarkTop = (key, character) => {
  const scroller = document.querySelector(${JSON.stringify(SCROLLER)});
  const row = scroller?.querySelector('[data-virtual-list-item-key="' + CSS.escape(key) + '"]');
  if (scroller == null || row == null) return null;
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let remaining = character;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (remaining < node.length) {
      const range = document.createRange();
      range.setStart(node, remaining);
      range.setEnd(node, remaining + 1);
      return range.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }
    remaining -= node.length;
  }
  return null;
};
window.__traceBookmark = (duration, key, character) => new Promise((resolve) => {
  const tops = [];
  const end = performance.now() + duration;
  const step = () => {
    tops.push(window.__bookmarkTop(key, character));
    if (performance.now() < end) requestAnimationFrame(step);
    else resolve(tops);
  };
  requestAnimationFrame(step);
});
`;

const Frame = Schema.Struct({
  scrollTop: Schema.Finite,
  distance: Schema.Finite,
  firstKey: Schema.String,
  firstOffset: Schema.Finite,
  probe: Schema.Finite,
});

type Frame = typeof Frame.Type;

const decodeFrames = Schema.decodeUnknownSync(Schema.Array(Frame));

const decodeNumbers = Schema.decodeUnknownSync(Schema.Array(Schema.Finite));

const decodeBooleans = Schema.decodeUnknownSync(Schema.Array(Schema.Boolean));

const decodeBoolean = Schema.decodeUnknownSync(Schema.Boolean);

const decodeNumber = Schema.decodeUnknownSync(Schema.Finite);

const TraceFrame = Schema.Struct({
  scrollTop: Schema.Finite,
  range: Schema.Finite,
  rows: Schema.Array(Schema.Struct({ key: Schema.String, top: Schema.Finite })),
});

type TraceFrame = typeof TraceFrame.Type;

const decodeTrace = Schema.decodeUnknownSync(Schema.Array(TraceFrame));

const Bookmark = Schema.Struct({
  key: Schema.String,
  character: Schema.Int,
  glyph: Schema.String,
  top: Schema.Finite,
});

type Bookmark = typeof Bookmark.Type;

const decodeBookmark = Schema.decodeUnknownSync(
  Schema.OptionFromNullOr(Bookmark)
);

const decodeTops = Schema.decodeUnknownSync(
  Schema.Array(Schema.OptionFromNullOr(Schema.Finite))
);

const freePort = async (): Promise<number> => {
  const server = createNetServer().listen(0, LOOPBACK);

  await once(server, "listening");

  const address = server.address();

  server.close();
  await once(server, "close");

  if (address === null || Predicate.isString(address)) {
    throw new Error(
      "judges/transcript-scroll.ts: the kernel gave no loopback port."
    );
  }

  return address.port;
};

/** Samples the list once per animation frame for `ms`; `probe` names a marked element to track. */
const sampleFrames = async (
  page: Page,
  ms: number,
  probe = ""
): Promise<ReadonlyArray<Frame>> =>
  decodeFrames(
    await page.evaluate(`window.__sample(${ms}, ${JSON.stringify(probe)})`)
  );

const markVisible = async (
  page: Page,
  selector: string,
  probe: string
): Promise<boolean> =>
  decodeBoolean(
    await page.evaluate(
      `window.__markVisible(${JSON.stringify(selector)}, ${JSON.stringify(probe)})`
    )
  );

const pillVisible = async (page: Page): Promise<boolean> =>
  decodeBoolean(await page.evaluate("window.__pill()"));

const takeLongTasks = async (page: Page): Promise<ReadonlyArray<number>> =>
  decodeNumbers(await page.evaluate("window.__takeLongTasks()"));

const changes = (
  frames: ReadonlyArray<Frame>,
  pick: (frame: Frame) => number
): number =>
  frames
    .slice(1)
    .filter(
      (frame, index) =>
        Math.abs(pick(frame) - pick(frames[index] ?? frame)) > 0.5
    ).length;

const maxDistance = (frames: ReadonlyArray<Frame>): number =>
  Math.max(0, ...frames.map((frame) => frame.distance));

const click = async (page: Page, testId: string): Promise<void> => {
  await page.click(`[data-testid="${testId}"]`);
};

const wheelUp = async (page: Page, pixels: number): Promise<void> => {
  const box = await page.locator(SCROLLER).boundingBox();

  if (box !== null) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }

  for (let moved = 0; moved < pixels; moved += 100) {
    await page.mouse.wheel(0, -100);
    await sleep(16);
  }
};

const followPhase = async (page: Page) => {
  await takeLongTasks(page);
  await click(page, "stream-on");

  const frames = await sampleFrames(page, SECONDS * 1000);
  const tasks = await takeLongTasks(page);

  const streamedCode = decodeBooleans(
    await page.evaluate("window.__streamedCode()")
  );

  return {
    frames: frames.length,
    maxDistancePx: maxDistance(frames),
    framesOver1Px: frames.filter((frame) => frame.distance > 1).length,
    codeBlocks: streamedCode.length,
    codeBlocksHighlighted: streamedCode.filter(Boolean).length,
    longTasks: {
      count: tasks.length,
      totalMs: Math.round(tasks.reduce((sum, value) => sum + value, 0)),
      maxMs: Math.round(Math.max(0, ...tasks)),
      seconds: SECONDS,
    },
  };
};

/** How far the nested-wheel check scrolls the box inside the last row. */
const NESTED_WHEEL_PX = 300;

/** How long the nested-wheel check watches replies stream after the wheel. */
const NESTED_WATCH_MS = 2500;

const nestedWheelPhase = async (page: Page) => {
  await click(page, "stream-off");
  await sleep(300);

  const nested = decodeBoolean(await page.evaluate("window.__nest()"));

  await page.evaluate("window.__twoFrames()");

  const box = await page.locator("[data-judge-nested]").boundingBox();

  if (box !== null) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

    for (let moved = 0; moved < NESTED_WHEEL_PX; moved += 100) {
      await page.mouse.wheel(0, -100);
      await sleep(16);
    }
  }

  await sleep(300);

  const boxScrollTop = decodeNumber(await page.evaluate("window.__nested()"));

  await click(page, "stream-on");

  const frames = await sampleFrames(page, NESTED_WATCH_MS);
  const pill = await pillVisible(page);

  await page.evaluate("window.__unnest()");

  return {
    nested: nested && box !== null,
    // The box took the wheel: it moved up from 1,000 px.
    boxScrollTop,
    frames: frames.length,
    maxDistancePx: maxDistance(frames),
    pill,
  };
};

const scrollUpPhase = async (page: Page) => {
  await wheelUp(page, 800);
  await sleep(400);

  const pill = await pillVisible(page);
  const frames = await sampleFrames(page, 2500);
  const [first] = frames;
  const firstKey = first?.firstKey ?? "";

  return {
    pill,
    frames: frames.length,
    // Reported, not checked: a turn committing at the end can move a parked row's frozen height
    // across the reader's place, and the list holds the reader by moving `scrollTop`.
    scrollTopChanges: changes(frames, (frame) => frame.scrollTop),
    // What the reader sees, as in the land checks: a frame whose first visible row changed or sits
    // more than 1 px (whole-px `scrollTop`) from where it was.
    anchorMoves:
      frames.filter(
        (frame) => Math.abs(frame.firstOffset - (first?.firstOffset ?? 0)) > 1
      ).length + frames.filter((frame) => frame.firstKey !== firstKey).length,
  };
};

const expandPhase = async (page: Page) => {
  await click(page, "stream-off");
  await sleep(300);

  let fold = await markVisible(page, '[data-testid="turn-fold"]', "fold");

  // Scroll up until a fold sits wholly in view, past the streamed reply's long fence; the samples
  // below start after the last wheel.
  for (let tries = 0; !fold && tries < 30; tries += 1) {
    await wheelUp(page, 400);
    await sleep(300);
    fold = await markVisible(page, '[data-testid="turn-fold"]', "fold");
  }

  const foldSampling = sampleFrames(page, 1000, "fold");

  if (fold) {
    await page.click('[data-probe="fold"]');
  }

  const afterFold = await foldSampling;

  // The fold opened its turn: the command it ran is a tool row whose output opens in place.
  const tool = await markVisible(
    page,
    '[data-timeline-row-kind="work"] summary',
    "tool"
  );

  const toolSampling = sampleFrames(page, tool ? 1000 : 0, "tool");

  if (tool) {
    await page.click('[data-probe="tool"]');
  }

  const afterTool = await toolSampling;

  return {
    opened: (fold ? 1 : 0) + (tool ? 1 : 0),
    scrollTopChanges:
      changes(afterFold, (frame) => frame.scrollTop) +
      changes(afterTool, (frame) => frame.scrollTop),
    controlMoves:
      changes(afterFold, (frame) => frame.probe) +
      changes(afterTool, (frame) => frame.probe),
  };
};

const pillPhase = async (page: Page) => {
  await click(page, "stream-on");
  await click(page, "scroll-to-end");
  await sleep(800);

  const frames = await sampleFrames(page, 2000);
  const visibleAfter = await pillVisible(page);

  await click(page, "stream-off");
  await sleep(300);

  return {
    maxDistancePx: maxDistance(frames),
    framesOver1Px: frames.filter((frame) => frame.distance > 1).length,
    visibleAfter,
  };
};

const switchPhase = async (page: Page) => {
  await wheelUp(page, 3000);
  await sleep(500);

  const [before] = await sampleFrames(page, 50);

  await click(page, "switch-b");
  await sleep(800);
  await click(page, "switch-a");
  await sleep(1200);

  const [after] = await sampleFrames(page, 50);

  return {
    before,
    after,
    keyKept:
      before !== undefined &&
      before.firstKey !== "" &&
      before.firstKey === after?.firstKey,
    offsetDeltaPx: Math.abs(
      (before?.firstOffset ?? 0) - (after?.firstOffset ?? 0)
    ),
  };
};

const rest = async (page: Page): Promise<void> => {
  await page.evaluate("window.__rest()");
};

/** One wheel gesture of `GESTURE_TICKS` ticks, `direction` 1 down or -1 up, traced per frame. */
const gesture = async (
  page: Page,
  direction: 1 | -1
): Promise<ReadonlyArray<TraceFrame>> => {
  await page.evaluate("window.__startTrace()");

  for (let tick = 0; tick < GESTURE_TICKS; tick += 1) {
    await page.mouse.wheel(0, direction * GESTURE_TICK_PX);
    await page.evaluate("window.__twoFrames()");
  }

  await rest(page);

  return decodeTrace(await page.evaluate("window.__stopTrace()"));
};

/** How far the rows on screen moved from one frame to the next, read on a row both frames show. */
const contentSteps = (frames: ReadonlyArray<TraceFrame>): Array<number> =>
  frames.slice(1).flatMap((frame, index) => {
    const previous = frames[index]?.rows ?? [];

    const shared = frame.rows.find((row) =>
      previous.some((other) => other.key === row.key)
    );

    const before = previous.find((row) => row.key === shared?.key);

    return shared === undefined || before === undefined
      ? []
      : [shared.top - before.top];
  });

const summarizeGesture = (
  frames: ReadonlyArray<TraceFrame>,
  direction: 1 | -1
) => {
  const ranges = frames.map((frame) => frame.range);

  const rangeSteps = frames
    .slice(1)
    .map((frame, index) => Math.abs(frame.range - (frames[index]?.range ?? 0)));

  // Scrolling down, `scrollTop` grows and rows rise; a reversal is a step the other way.
  const scrollTopReversals = frames
    .slice(1)
    .filter(
      (frame, index) =>
        direction * (frame.scrollTop - (frames[index]?.scrollTop ?? 0)) < -1
    ).length;

  const contentReversals = contentSteps(frames).filter(
    (step) => direction * step > 1
  ).length;

  const travelPx = Math.round(
    Math.abs((frames.at(-1)?.scrollTop ?? 0) - (frames[0]?.scrollTop ?? 0))
  );

  const rangeMaxStepPx = Math.max(0, ...rangeSteps);

  return {
    held:
      travelPx >= GESTURE_MIN_TRAVEL_PX &&
      rangeMaxStepPx <= 1 &&
      scrollTopReversals === 0 &&
      contentReversals === 0,
    frames: frames.length,
    travelPx,
    rangeMaxStepPx,
    rangeSpreadPx: Math.max(...ranges) - Math.min(...ranges),
    rangeStepsOver1Px: rangeSteps.filter((step) => step > 1).length,
    scrollTopReversals,
    contentReversals,
  };
};

/** Opens the harness at the end of thread A, as a fresh page. */
const load = async (page: Page, url: string): Promise<number> => {
  const started = performance.now();

  await page.goto(url);
  await page.waitForSelector(`${SCROLLER} [data-virtual-list-item-key]`, {
    timeout: 30_000,
  });
  await sleep(1500);

  return Math.round(performance.now() - started);
};

const rangePhase = async (page: Page, url: string) => {
  // A fresh load: the history above the end has never been on screen.
  await load(page, url);

  const box = await page.locator(SCROLLER).boundingBox();

  if (box !== null) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }

  const up = summarizeGesture(await gesture(page, -1), -1);
  const down = summarizeGesture(await gesture(page, 1), 1);

  return { up, down };
};

const tenths = (value: number): number => Math.round(value * 10) / 10;

/**
 * Per frame for `REFLOW_SETTLE_MS`, how far the bookmarked glyph sits from its place; none while
 * its row is off the list.
 */
const bookmarkShifts = async (
  page: Page,
  bookmark: Bookmark
): Promise<ReadonlyArray<Option.Option<number>>> => {
  const tops = decodeTops(
    await page.evaluate(
      `window.__traceBookmark(${REFLOW_SETTLE_MS}, ${JSON.stringify(bookmark.key)}, ${bookmark.character})`
    )
  );

  return tops.map((top) =>
    Option.map(top, (value) => tenths(Math.abs(value - bookmark.top)))
  );
};

/** Clicks the harness button `testId`, which changes thread A above the reader, and watches. */
const landPhase = async (page: Page, testId: string) => {
  await rest(page);

  const before = decodeNumber(await page.evaluate("window.__landed()"));
  const sampling = sampleFrames(page, LAND_WATCH_MS);

  await click(page, testId);

  const frames = await sampling;
  const after = decodeNumber(await page.evaluate("window.__landed()"));
  const [first] = frames;
  const firstKey = first?.firstKey ?? "";

  return {
    landed: after === before + 1,
    frames: frames.length,
    firstKey,
    scrollTopShiftPx: tenths(
      Math.abs((frames.at(-1)?.scrollTop ?? 0) - (first?.scrollTop ?? 0))
    ),
    // `scrollTop` is whole px and each correction rounds the row to within half a px of the place
    // the list holds, so two in a row can step it by up to 1 px: a move is a frame more than 1 px
    // from where the row was, as in the extend check.
    anchorMoves:
      frames.filter(
        (frame) => Math.abs(frame.firstOffset - (first?.firstOffset ?? 0)) > 1
      ).length + frames.filter((frame) => frame.firstKey !== firstKey).length,
    maxOffsetShiftPx: tenths(
      Math.max(
        0,
        ...frames.map((frame) =>
          Math.abs(frame.firstOffset - (first?.firstOffset ?? 0))
        )
      )
    ),
  };
};

/** How far into history the range-after-reflow check starts, and the width it narrows to. */
const REFLOW_RANGE_UP_PX = 1600;

const REFLOW_RANGE_WIDTH = 390;

/** When the checked gesture starts after the width change; the reported one starts at once. */
const REFLOW_RANGE_DELAY_MS = 400;

/**
 * A fresh load at 1,440 px, a wheel up into history and a rest, the viewport narrowed, and after
 * `delayMs` the range gesture up.
 */
const rangeAfterReflowPhase = async (
  page: Page,
  url: string,
  delayMs: number
) => {
  await load(page, url);
  await wheelUp(page, REFLOW_RANGE_UP_PX);
  await rest(page);
  await page.setViewportSize({
    width: REFLOW_RANGE_WIDTH,
    height: VIEWPORT.height,
  });
  // The pointer stays where the wide viewport's middle was: over the narrow scroller again.
  const box = await page.locator(SCROLLER).boundingBox();

  if (box !== null) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }

  await sleep(delayMs);

  const up = summarizeGesture(await gesture(page, -1), -1);

  await page.setViewportSize(VIEWPORT);

  return { delayMs, ...up };
};

/** How far into history the probe-click check starts, and the width it narrows to. */
const PROBE_CLICK_UP_PX = 1600;

const PROBE_CLICK_WIDTH = 1000;

/**
 * A fresh load at 1,440 px, a wheel up into history and a rest, then the viewport narrowed so the
 * stale rows near the reader are drawn in the measuring box, and in the frame after it first draws
 * a scroll of 900 px up: the rows it held come on screen as it goes. Each must keep its listeners:
 * none loses a click listener while it stays in the list, and a fold among them opens on a click.
 */
const probeClickPhase = async (page: Page, url: string) => {
  await load(page, url);
  await wheelUp(page, PROBE_CLICK_UP_PX);
  await rest(page);
  // Wait past Place.ts's SETTLE_MS (150 ms) so the pre-resize scroll has settled before arming.
  await sleep(250);

  const armed = decodeBoolean(await page.evaluate("window.__armProbeScroll()"));

  await page.setViewportSize({
    width: PROBE_CLICK_WIDTH,
    height: VIEWPORT.height,
  });

  // A list that never draws the box (`--broken estimate`) never scrolls: the check fails on it.
  const scrolled = await page
    .waitForFunction("window.__probeScrolled === true", undefined, {
      timeout: 5000,
    })
    .then(() => true)
    .catch(() => false);

  await rest(page);
  await sleep(500);

  const probed = decodeNumber(
    await page.evaluate("(window.__probed ?? []).length")
  );

  const liveRemovals = decodeNumber(
    await page.evaluate("window.__liveRemovals()")
  );

  const foldKey = Schema.decodeUnknownSync(Schema.String)(
    await page.evaluate("window.__markProbedFold()")
  );

  let opened = false;

  if (foldKey !== "") {
    await rest(page);
    await page.click('[data-probe="probed-fold"]');
    await sleep(300);
    opened =
      (await page.getAttribute(
        '[data-probe="probed-fold"]',
        "aria-expanded"
      )) === "true";
  }

  await page.evaluate("window.__watchRemovals = false");
  await page.setViewportSize(VIEWPORT);

  return { armed: armed && scrolled, probed, liveRemovals, foldKey, opened };
};

/**
 * A fresh load at `width`, a wheel up to the top of the measured range, then a pause: history
 * joins above the reader, who must not move.
 */
const extendPhase = async (page: Page, url: string, width: number) => {
  await page.setViewportSize({ width, height: VIEWPORT.height });
  await load(page, url);
  await rest(page);

  const box = await page.locator(SCROLLER).boundingBox();

  if (box !== null) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }

  let ticks = 0;

  for (
    let top = Number.POSITIVE_INFINITY;
    top > 0 && ticks < EXTEND_MAX_TICKS;
    ticks += 1
  ) {
    await page.mouse.wheel(0, -EXTEND_TICK_PX);
    await page.evaluate("window.__twoFrames()");
    top = decodeNumber(
      await page.evaluate(
        `document.querySelector(${JSON.stringify(SCROLLER)}).scrollTop`
      )
    );
  }

  // The pause starts at the last wheel: the list measures history 150 ms on, inside the watch.
  await page.evaluate("window.__startTrace()");

  const frames = await sampleFrames(page, EXTEND_WATCH_MS);
  const trace = decodeTrace(await page.evaluate("window.__stopTrace()"));
  const [first] = frames;
  const firstKey = first?.firstKey ?? "";
  const ranges = trace.map((frame) => frame.range);

  await page.setViewportSize(VIEWPORT);

  return {
    width,
    ticks,
    frames: frames.length,
    firstKey,
    lastKey: frames.at(-1)?.firstKey ?? "",
    rangeGrowthPx: Math.round(
      Math.max(0, ...ranges) - (ranges[0] ?? Number.POSITIVE_INFINITY)
    ),
    keyChanges: frames.filter((frame) => frame.firstKey !== firstKey).length,
    // `scrollTop` is whole px, so each join rounds the row by up to half a px either way: a move is
    // a frame more than 1 px from where the row was.
    offsetMoves: frames.filter(
      (frame) => Math.abs(frame.firstOffset - (first?.firstOffset ?? 0)) > 1
    ).length,
    maxOffsetShiftPx: tenths(
      Math.max(
        0,
        ...frames.map((frame) =>
          Math.abs(frame.firstOffset - (first?.firstOffset ?? 0))
        )
      )
    ),
  };
};

const nodeCount = async (page: Page): Promise<number> =>
  decodeNumber(await page.evaluate("window.__nodes()"));

const reflowPhase = async (page: Page) => {
  await wheelUp(page, 2400);
  await rest(page);

  const bookmark = decodeBookmark(await page.evaluate("window.__bookmark()"));
  const [before] = await sampleFrames(page, 50);
  const steps = [];

  for (const width of REFLOW_WIDTHS) {
    await page.setViewportSize({ width, height: VIEWPORT.height });

    const shifts = Option.isSome(bookmark)
      ? await bookmarkShifts(page, bookmark.value)
      : [];

    const shiftPx = Option.flatten(Option.fromUndefinedOr(shifts.at(-1)));
    const [after] = await sampleFrames(page, 50);

    const firstOffsetDeltaPx = tenths(
      Math.abs((after?.firstOffset ?? 0) - (before?.firstOffset ?? 0))
    );

    steps.push({
      width,
      held: Option.exists(shiftPx, (shift) => shift <= REFLOW_TOLERANCE_PX),
      shiftPx: Option.getOrNull(shiftPx),
      // A frame with the glyph's row off the list counts as unbounded.
      maxShiftPx: shifts.some(Option.isNone)
        ? null
        : Math.max(0, ...shifts.flatMap(Option.toArray)),
      // The coarser place: the first visible row and its offset, as the list itself keeps it.
      rowKept:
        after !== undefined &&
        after.firstKey === before?.firstKey &&
        firstOffsetDeltaPx <= 1,
      firstKey: after?.firstKey ?? "",
      firstOffsetDeltaPx,
    });
  }

  return {
    bookmark: Option.getOrNull(bookmark),
    firstKey: before?.firstKey ?? "",
    firstOffset: tenths(before?.firstOffset ?? 0),
    steps,
  };
};

const run = async (page: Page, port: number) => {
  const params = new URLSearchParams();

  if (values.broken !== "") {
    params.set("broken", values.broken);
  }

  const query = params.size === 0 ? "" : `?${params.toString()}`;

  const url = `http://${LOOPBACK}:${port}/src/timeline/harness/index.html${query}`;
  const loadMs = await load(page, url);
  const rows = decodeNumber(await page.evaluate("window.__rows()"));
  const nodesOnLoad = await nodeCount(page);
  const atEndOnLoad = maxDistance(await sampleFrames(page, 300));
  const follow = await followPhase(page);
  const nestedWheel = await nestedWheelPhase(page);
  const scrollUp = await scrollUpPhase(page);
  const expand = await expandPhase(page);
  const pill = await pillPhase(page);
  const threadSwitch = await switchPhase(page);
  const range = await rangePhase(page, url);
  const nodesAfterRange = await nodeCount(page);
  const reflow = await reflowPhase(page);
  const insertAbove = await landPhase(page, "insert-above");
  const arrive = await landPhase(page, "arrive");
  const insertFar = await landPhase(page, "insert-far");
  const arriveFar = await landPhase(page, "arrive-far");
  const removeFar = await landPhase(page, "remove-far");
  const extend = [];

  for (const width of EXTEND_WIDTHS) {
    extend.push(await extendPhase(page, url, width));
  }

  const rangeAfterReflow = await rangeAfterReflowPhase(
    page,
    url,
    REFLOW_RANGE_DELAY_MS
  );

  const rangeAtReflow = await rangeAfterReflowPhase(page, url, 0);
  const probeClick = await probeClickPhase(page, url);

  return {
    rows,
    loadMs,
    nodes: { onLoad: nodesOnLoad, afterRange: nodesAfterRange },
    atEndOnLoad,
    follow,
    nestedWheel,
    scrollUp,
    expand,
    pill,
    switch: threadSwitch,
    range,
    reflow,
    insertAbove,
    arrive,
    insertFar,
    arriveFar,
    removeFar,
    extend,
    rangeAfterReflow,
    rangeAtReflow,
    probeClick,
  };
};

/** History joined above the paused reader and nothing on screen moved. */
const extended = (phase: {
  readonly rangeGrowthPx: number;
  readonly keyChanges: number;
  readonly offsetMoves: number;
}): boolean =>
  phase.rangeGrowthPx >= VIEWPORT.height &&
  phase.keyChanges === 0 &&
  phase.offsetMoves === 0;

/** A change above the reader landed, the list made room for it, and nothing on screen moved. */
const landed = (phase: {
  readonly landed: boolean;
  readonly scrollTopShiftPx: number;
  readonly anchorMoves: number;
}): boolean =>
  phase.landed &&
  phase.scrollTopShiftPx >= LAND_MIN_SHIFT_PX &&
  phase.anchorMoves === 0;

/** Rows came from the measuring box into the list with their listeners: a fold among them opens. */
const keptListeners = (phase: {
  readonly armed: boolean;
  readonly probed: number;
  readonly liveRemovals: number;
  readonly foldKey: string;
  readonly opened: boolean;
}): boolean =>
  phase.armed &&
  phase.probed > 0 &&
  phase.liveRemovals === 0 &&
  phase.foldKey !== "" &&
  phase.opened;

const main = async () => {
  const port = await freePort();

  const vite = await createViteServer({
    configFile: path.join(root, "apps/web/vite.config.ts"),
    root: path.join(root, "apps/web"),
    logLevel: "error",
    server: { host: LOOPBACK, port, strictPort: true },
  });

  await vite.listen();

  const browser = await chromium.launch({ headless: !values.headed });

  const page = await browser.newPage({ viewport: VIEWPORT });

  const errors: Array<string> = [];

  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  await page.addInitScript(PAGE_SCRIPT);

  const result = await run(page, port);

  await browser.close();
  await vite.close();

  const checks = {
    follow: result.follow.maxDistancePx <= 1 && result.atEndOnLoad <= 1,
    longTasks:
      result.follow.longTasks.maxMs <= LONG_TASK_MAX_MS &&
      result.follow.longTasks.totalMs <= (LONG_TASK_TOTAL_MS * SECONDS) / 6,
    highlighted:
      result.follow.codeBlocks === 2 &&
      result.follow.codeBlocksHighlighted === 2,
    nestedWheel:
      result.nestedWheel.nested &&
      result.nestedWheel.boxScrollTop < 1000 &&
      result.nestedWheel.maxDistancePx <= 1 &&
      !result.nestedWheel.pill,
    scrollUp: result.scrollUp.pill && result.scrollUp.anchorMoves === 0,
    expand:
      result.expand.opened === 2 &&
      result.expand.scrollTopChanges === 0 &&
      result.expand.controlMoves === 0,
    pill: result.pill.maxDistancePx <= 1 && !result.pill.visibleAfter,
    switch: result.switch.keyKept && result.switch.offsetDeltaPx <= 1,
    range: result.range.up.held && result.range.down.held,
    reflow:
      result.reflow.bookmark !== null &&
      result.reflow.steps.every((step) => step.held),
    insertAbove: landed(result.insertAbove),
    arrive: landed(result.arrive),
    insertFar: landed(result.insertFar),
    arriveFar: landed(result.arriveFar),
    removeFar: landed(result.removeFar),
    extend:
      result.extend.length === EXTEND_WIDTHS.length &&
      result.extend.every(extended),
    rangeAfterReflow: result.rangeAfterReflow.held,
    probeClick: keptListeners(result.probeClick),
    errors: errors.length === 0,
  };

  // Under a broken control every check counts, so the control's failure still shows in the exit.
  const known: ReadonlySet<string> =
    values.broken === "" ? KNOWN_FAILING : new Set();

  const entries = Object.entries(checks);

  const failed = entries
    .filter(([name, passed]) => !passed && !known.has(name))
    .map(([name]) => name);

  const fixed = entries
    .filter(([name, passed]) => passed && known.has(name))
    .map(([name]) => name);

  const ok = failed.length === 0 && fixed.length === 0;

  process.stdout.write(
    `${JSON.stringify({ ok, ui: UI, broken: values.broken, failed, knownFailing: [...known], fixed, checks, ...result, errors })}\n`
  );
  process.exitCode = ok ? 0 : 1;
};

await main();
