import { afterEach, describe, expect, it, vi } from "@effect/vitest";

import {
  FIND_ACTIVE_HIGHLIGHT,
  FIND_HIGHLIGHT,
  findRangesIn,
  makePainter,
} from "../src/features/thread/ThreadFindBar.ts";
import { minimapFocusIndex } from "../src/features/thread/TimelineMinimap.ts";
import {
  IMAGE_LOAD_ATTRIBUTE,
  markImageLoad,
} from "../src/features/thread/TranscriptImage.ts";

const LIST_ID = "transcript-find";

const listOf = (html: string): HTMLElement => {
  const list = document.createElement("div");

  list.id = LIST_ID;
  list.innerHTML = html;
  document.body.append(list);

  return list;
};

class FakeHighlight {
  readonly ranges: ReadonlyArray<Range>;

  constructor(...ranges: ReadonlyArray<Range>) {
    this.ranges = ranges;
  }
}

const stubHighlights = () => {
  const highlights = new Map<string, FakeHighlight>();

  vi.stubGlobal("Highlight", FakeHighlight);
  vi.stubGlobal("CSS", { escape: (text: string) => text, highlights });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    queueMicrotask(run);

    return 1;
  });

  return highlights;
};

const countOf = (
  highlights: ReadonlyMap<string, FakeHighlight>,
  name: string
): number => highlights.get(name)?.ranges.length ?? 0;

describe("find in thread", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("finds words in the transcript and skips its controls", () => {
    const list = listOf(
      [
        "<p>South bed, south fence</p>",
        '<div role="toolbar"><span>south</span></div>',
        '<div class="chat-markdown-codeblock-header">south.ts</div>',
        "<button>Copy south</button>",
        '<button data-findable="">Worked on the south bed</button>',
        '<span aria-hidden="true">south</span>',
        "<div data-list-probe>south</div>",
        "<div data-find-active><p>south again</p></div>",
      ].join("")
    );
    const found = findRangesIn(list, "SOUTH");

    expect(found.map(({ range }) => range.toString())).toStrictEqual([
      "South",
      "south",
      "south",
      "south",
    ]);
    expect(found.map(({ active }) => active)).toStrictEqual([
      false,
      false,
      false,
      true,
    ]);
    expect(findRangesIn(list, "  ")).toStrictEqual([]);
  });

  it("repaints when the query or the transcript changes", async () => {
    const highlights = stubHighlights();
    const list = listOf("<p>bean row</p>");
    const painter = makePainter({ listId: LIST_ID, query: "bean" });

    expect(countOf(highlights, FIND_HIGHLIGHT)).toBe(1);

    painter.follow({ listId: LIST_ID, query: "row" });

    expect(countOf(highlights, FIND_HIGHLIGHT)).toBe(1);
    expect(countOf(highlights, FIND_ACTIVE_HIGHLIGHT)).toBe(0);

    list.insertAdjacentHTML("beforeend", "<p data-find-active>row two</p>");
    await vi.waitFor(() => {
      expect(countOf(highlights, FIND_ACTIVE_HIGHLIGHT)).toBe(1);
    });

    painter.dispose();

    expect(highlights.size).toBe(0);
  });

  it("opens the closed details blocks that hold the active match", () => {
    stubHighlights();
    const list = listOf(
      [
        '<div data-find-active><details data-slot="markdown-details"><summary>Garden</summary>',
        '<details data-slot="markdown-details"><summary>North</summary><p>bean row</p></details>',
        "</details></div>",
        '<details data-slot="markdown-details"><summary>South</summary><p>bean row</p></details>',
      ].join("")
    );
    const painter = makePainter({ listId: LIST_ID, query: "bean" });

    expect(
      [...list.querySelectorAll("details")].map((element) => element.open)
    ).toStrictEqual([true, true, false]);

    painter.dispose();
  });
});

describe("the timeline minimap", () => {
  it("moves focus with the arrows and stops at the ends", () => {
    expect(minimapFocusIndex("ArrowDown", 0, 4)).toBe(1);
    expect(minimapFocusIndex("ArrowUp", 0, 4)).toBe(0);
    expect(minimapFocusIndex("ArrowDown", 3, 4)).toBe(3);
    expect(minimapFocusIndex("ArrowDown", -1, 4)).toBe(0);
  });

  it("jumps focus with Home and End and ignores other keys", () => {
    expect(minimapFocusIndex("End", 0, 4)).toBe(3);
    expect(minimapFocusIndex("Home", 2, 4)).toBe(0);
    expect(minimapFocusIndex("Enter", 1, 4)).toBeUndefined();
    expect(minimapFocusIndex("End", 0, 0)).toBeUndefined();
  });
});

describe("transcript images", () => {
  it("marks a failed load on the image and its frame for the fallback", () => {
    const frame = document.createElement("span");
    const image = document.createElement("img");

    frame.append(image);
    markImageLoad(image, "loading");
    markImageLoad(image, "failed");

    expect(image.getAttribute(IMAGE_LOAD_ATTRIBUTE)).toBe("failed");
    expect(frame.getAttribute(IMAGE_LOAD_ATTRIBUTE)).toBe("failed");
  });
});
