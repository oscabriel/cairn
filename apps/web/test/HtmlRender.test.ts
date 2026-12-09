import {
  frameRequestOf,
  HTML_RENDER_MAX_FIT_HEIGHT,
  HTML_RENDER_MIN_HEIGHT,
  htmlRenderFrameHeight,
  htmlRenderThemeFragment,
} from "@cairn/domain/HtmlRender";
import type { HtmlRenderRef } from "@cairn/domain/HtmlRender";
import { AttachmentId } from "@cairn/domain/Ids";
import { Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  HTML_ZOOM_MAX,
  HTML_ZOOM_MIN,
  htmlZoomBy,
  htmlZoomKey,
  zoomPercent,
} from "../src/features/thread/HtmlRenderDialog.ts";
import {
  isInlineImage,
  pageTheme,
} from "../src/features/thread/HtmlRenderFrame.ts";
import { deriveFromItems } from "../src/features/thread/TranscriptModel.ts";
import type {
  DeriveContext,
  TimelineRow,
} from "../src/features/thread/TranscriptModel.ts";
import { NO_LIVE_TEXT } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";

const STARTED = 1_765_000_000_000;

const RENDER: HtmlRenderRef = {
  attachmentId: AttachmentId.make("att-0123456789abcdef01234567"),
  title: "Bed yields",
  height: 400,
  heights: [
    [320, 900],
    [375, 820],
    [430, 700],
    [640, 520],
    [728, 460],
    [1000, 380],
  ],
};

const item = (
  entryId: number,
  role: TranscriptItem["role"],
  content: TranscriptItem["content"]
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: role === "user" ? "cairn.user" : "message",
  role,
  from: role === "user" ? "user" : null,
  content,
  data: null,
  truncated: false,
});

const toolResult = (
  entryId: number,
  callId: string,
  toolName: string,
  content: TranscriptItem["content"],
  details: TranscriptItem["content"] = null
) =>
  item(entryId, "tool_result", [
    {
      role: "toolResult",
      toolCallId: callId,
      toolName,
      content,
      isError: false,
      timestamp: STARTED + entryId * 1000,
      ...(details === null ? {} : { details }),
    },
  ]);

const renderTurn: ReadonlyArray<TranscriptItem> = [
  item(1, "user", [{ role: "user", content: "Chart the beds" }]),
  item(2, "assistant", [
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call-preview",
          name: "html_preview",
          arguments: { html: "<p>draft</p>" },
        },
      ],
      stopReason: "toolUse",
    },
  ]),
  toolResult(3, "call-preview", "html_preview", [
    { type: "text", text: "Rendered at 720px wide." },
    {
      _tag: "ImageRef",
      entryId: 3,
      index: 1,
      mimeType: "image/png",
      bytes: 1234,
    },
  ]),
  item(4, "assistant", [
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call-render",
          name: "html_render",
          arguments: { html: "<p>final</p>", title: "Bed yields", height: 400 },
        },
      ],
      stopReason: "toolUse",
    },
  ]),
  toolResult(
    5,
    "call-render",
    "html_render",
    [{ type: "text", text: "Shown to the reader above your reply." }],
    {
      htmlRender: {
        attachmentId: RENDER.attachmentId,
        title: RENDER.title,
        height: RENDER.height,
        heights: RENDER.heights.map(([width, height]) => [width, height]),
      },
    }
  ),
];

const reply = item(6, "assistant", [
  {
    role: "assistant",
    content: [{ type: "text", text: "The south bed yields most." }],
    stopReason: "stop",
  },
]);

const context = (overrides: Partial<DeriveContext> = {}): DeriveContext => ({
  phase: "idle",
  runStartedAtMs: Option.none(),
  live: NO_LIVE_TEXT,
  approvals: [],
  children: [],
  visibility: "showAll",
  expandedTurns: new Set(),
  expandedGroups: new Set(),
  expandAll: false,
  outbox: [],
  ...overrides,
});

const tags = (rows: ReadonlyArray<TimelineRow>) => rows.map((row) => row._tag);

describe("an html render in the thread", () => {
  it("sits above the reply, outside the folded work, without the preview screenshot", () => {
    const rows = deriveFromItems([...renderTurn, reply], context());
    const render = rows.find((row) => row._tag === "HtmlRender");

    expect(tags(rows)).toStrictEqual([
      "User",
      "TurnFold",
      "HtmlRender",
      "Assistant",
    ]);
    expect(render?._tag === "HtmlRender" && render.render).toStrictEqual(
      RENDER
    );
    expect(render?.searchText).toBe("Bed yields");
  });

  it("shows while the turn is still working", () => {
    const rows = deriveFromItems(renderTurn, context({ phase: "working" }));

    expect(tags(rows).slice(-2)).toStrictEqual(["HtmlRender", "WorkingHeader"]);
    expect(tags(rows)).not.toContain("ViewedImages");
  });

  it("names the steps in the work log", () => {
    const rows = deriveFromItems(
      [...renderTurn, reply],
      context({ expandAll: true })
    );
    const summaries = rows.flatMap((row) => {
      if (row._tag === "WorkGroup") {
        return row.items.map((work) => work.summary);
      }

      return row._tag === "WorkItem" ? [row.item.summary] : [];
    });
    const preview = rows
      .flatMap((row) => (row._tag === "WorkGroup" ? row.items : []))
      .find((work) => work.summary === "Previewed HTML");

    expect(summaries).toStrictEqual([
      "Previewed HTML",
      'Rendered "Bed yields"',
    ]);
    expect(
      preview?.result.pipe(Option.map((result) => result.images.length))
    ).toStrictEqual(Option.some(1));
  });
});

describe("the frame height", () => {
  it("starts from the height measured nearest the column width", () => {
    expect(htmlRenderFrameHeight(RENDER, 350, Option.none())).toBe(900);
    expect(htmlRenderFrameHeight(RENDER, 720, Option.none())).toBe(520);
    expect(htmlRenderFrameHeight(RENDER, 1000, Option.none())).toBe(380);
  });

  it("uses the agent's height when nothing was measured", () => {
    expect(
      htmlRenderFrameHeight({ ...RENDER, heights: [] }, 500, Option.none())
    ).toBe(400);
  });

  it("follows the page's own reports, clamped", () => {
    expect(htmlRenderFrameHeight(RENDER, 720, Option.some(612.2))).toBe(613);
    expect(htmlRenderFrameHeight(RENDER, 720, Option.some(3))).toBe(
      HTML_RENDER_MIN_HEIGHT
    );
    expect(htmlRenderFrameHeight(RENDER, 720, Option.some(1e9))).toBe(
      HTML_RENDER_MAX_FIT_HEIGHT
    );
  });
});

const zoomKey = (pressed: string, composing = false) =>
  htmlZoomKey({ key: pressed, alt: false, composing });

describe("messages from the frame", () => {
  it("takes size, link, image and escape requests and drops anything else", () => {
    const sent = [
      {
        jsonrpc: "2.0",
        method: "ui/notifications/size-changed",
        params: { height: 240 },
      },
      {
        jsonrpc: "2.0",
        id: "cairn-link-1",
        method: "ui/open-link",
        params: { url: "https://example.com/a" },
      },
      {
        jsonrpc: "2.0",
        id: 1,
        method: "ui/open-link",
        params: { url: "file:///etc/passwd" },
      },
      {
        jsonrpc: "2.0",
        method: "cairn/notifications/open-image",
        params: { src: "data:image/png;base64,AAAA", name: "" },
      },
      { jsonrpc: "2.0", method: "cairn/notifications/pressed-escape" },
      { method: "ui/open-link" },
    ];

    expect(sent.map(frameRequestOf)).toStrictEqual([
      Option.some({ _tag: "Resized", height: 240 }),
      Option.some({
        _tag: "OpenedLink",
        id: "cairn-link-1",
        url: "https://example.com/a",
      }),
      Option.none(),
      Option.some({
        _tag: "OpenedImage",
        src: "data:image/png;base64,AAAA",
        alt: "Image",
      }),
      Option.some({ _tag: "PressedEscape" }),
      Option.none(),
    ]);
    expect(
      ["data:image/png;base64,AAAA", "https://example.com/a.png"].map(
        isInlineImage
      )
    ).toStrictEqual([true, false]);
  });

  it("passes the theme in the address and reads it from the page", () => {
    const root = document.documentElement;

    root.classList.add("dark");
    root.style.setProperty("--chart-1", "#68a8ff");

    const dark = pageTheme(root);

    root.classList.remove("dark");

    expect({
      appearance: dark.appearance,
      chart: dark.variables["--chart-1"],
      sansIsSystem: dark.variables["--font-sans"]?.includes("system-ui"),
      fragment: htmlRenderThemeFragment(dark).startsWith("#cairn-theme="),
      after: pageTheme(root).appearance,
    }).toStrictEqual({
      appearance: "dark",
      chart: "#68a8ff",
      sansIsSystem: true,
      fragment: true,
      after: "light",
    });
  });
});

describe("the full screen view", () => {
  it("zooms from 50% to 200% in quarter steps", () => {
    expect([
      htmlZoomBy(1, 1),
      htmlZoomBy(1, -1),
      htmlZoomBy(HTML_ZOOM_MAX, 1),
      htmlZoomBy(HTML_ZOOM_MIN, -1),
      htmlZoomBy(1.75, 0),
    ]).toStrictEqual([1.25, 0.75, HTML_ZOOM_MAX, HTML_ZOOM_MIN, 1]);
    expect(zoomPercent(1.25)).toBe("125%");
  });

  it("maps zoom keys", () => {
    expect([
      zoomKey("+"),
      zoomKey("="),
      zoomKey("-"),
      zoomKey("0"),
      zoomKey("x"),
    ]).toStrictEqual([1, 1, -1, 0, undefined]);
    expect(zoomKey("+", true)).toBeUndefined();
  });
});
