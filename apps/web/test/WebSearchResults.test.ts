import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { toolInspector } from "../src/features/thread/ToolInspector.ts";
import { toolSummary } from "../src/features/thread/ToolPresentation.ts";
import type { WorkItem } from "../src/features/thread/TranscriptModel.ts";
import {
  SNIPPET_LIMIT,
  webSearchOf,
} from "../src/features/thread/WebSearchResults.ts";

const QUERY = "raised garden bed soil depth";

const WEB_SEARCH_OUTPUT = [
  `Web search results for query: "${QUERY}"`,
  "",
  `Links: ${JSON.stringify([
    {
      title: "How deep should a raised bed be?",
      url: "https://www.gardenbeds.example/depth",
    },
    { title: "Soil for raised beds", url: "https://soil.example/beds?x=1" },
    { title: "Old link", url: "data:text/html,<p>beds</p>" },
    { title: "Repeated", url: "https://soil.example/beds?x=1" },
  ])}`,
  "",
  "Most guides recommend between 30 and 45 cm of soil.",
].join("\n");

const firecrawlReply = {
  success: true,
  data: {
    web: [
      {
        url: "https://compost.example/guide",
        title: "Compost guide",
        description: "Turn the pile   every\nweek and keep it damp.",
        position: 1,
      },
      {
        url: "https://mulch.example/",
        title: "Mulch basics",
        description: "x".repeat(SNIPPET_LIMIT + 50),
        position: 2,
      },
      {
        url: "https://untitled.example/page",
        description: "A record with a url and no title.",
        position: 3,
      },
    ],
  },
};

const EXECUTOR_OUTPUT = JSON.stringify({
  status: "completed",
  execution: {
    ok: true,
    value: {
      content: [{ type: "text", text: JSON.stringify(firecrawlReply) }],
      structuredContent: firecrawlReply,
    },
  },
});

const EXECUTOR_ARGS = {
  path: "tools.firecrawl.search",
  input: { query: "compost turning", limit: 2 },
};

const issuesReply = [
  {
    title: "Fix the compost timer",
    url: "https://api.github.com/repos/garden/beds/issues/7",
    state: "open",
  },
];

const BATCH_OUTPUT = JSON.stringify({
  status: "completed",
  execution: {
    ok: true,
    value: [
      { ok: true, value: firecrawlReply },
      { ok: true, value: issuesReply },
    ],
  },
});

const linkedOutput = (links: string): string =>
  [
    `Web search results for query: "${QUERY}"`,
    "",
    `Links: ${links}`,
    "",
    "Most guides recommend between 30 and 45 cm of soil.",
  ].join("\n");

const UNUSABLE_LINKS = linkedOutput("[1,2]");

const FTP_ONLY_LINKS = linkedOutput(
  JSON.stringify([{ title: "Mirror", url: "ftp://files.example/beds.txt" }])
);

const EMPTY_LINKS = linkedOutput("[]");

const executorUrlsOf = (
  args: Schema.Json,
  output: string
): Option.Option<ReadonlyArray<string>> =>
  Option.map(webSearchOf("executor_call", args, output), (found) =>
    found.results.map((result) => result.url)
  );

const searchLabel = (output: string, isError: boolean): string =>
  toolSummary(
    "WebSearch",
    { query: QUERY },
    Option.some({ text: output, isError, delegation: Option.none() }),
    false
  );

const InspectorMessage = UiSchema.TaggedEnum({
  Copied: { key: Schema.String },
});

const searchItem = (
  name: string,
  args: Schema.Json,
  output: string,
  isError: boolean
): WorkItem => ({
  key: "item:1",
  kind: "web",
  tool: Option.some({
    callId: "call-1",
    name,
    args,
    argsText: JSON.stringify(args),
  }),
  thinking: Option.none(),
  result: Option.some({
    text: output,
    isError,
    images: [],
    htmlRender: Option.none(),
    delegation: Option.none(),
    nestedCalls: 0,
    truncated: false,
  }),
  status: isError ? "failed" : "done",
  summary: name,
  durationMs: Option.some(900),
  diffStat: Option.none(),
  liveOutput: Option.none(),
});

const SearchHost = Html.component({
  name: "SearchHost",
  props: Schema.Struct({
    name: Schema.String,
    args: Schema.Json,
    output: Schema.String,
    isError: Schema.Boolean,
  }),
  model: Schema.Struct({ copied: Schema.Option(Schema.String) }),
  message: InspectorMessage,
}).make({
  init: () => ({ copied: Option.none() }),
  update: {
    Copied: ($, { key }) => $.evolve({ copied: Option.some(key) }),
  },
  view: (h, model) =>
    h.div.children(
      toolInspector(
        h,
        searchItem(h.props.name, h.props.args, h.props.output, h.props.isError),
        {
          copied: model.copied,
          onCopy: (key) => InspectorMessage.Copied({ key }),
        }
      )
    ),
});

describe("web search results", () => {
  it("reads a web search's links with their hosts and drops unsafe ones", () => {
    const search = webSearchOf(
      "WebSearch",
      { query: QUERY },
      WEB_SEARCH_OUTPUT
    );

    expect(Option.map(search, (found) => found.queries)).toStrictEqual(
      Option.some([QUERY])
    );
    expect(
      Option.map(search, (found) =>
        found.results.map((result) => [
          Option.getOrElse(result.title, () => ""),
          result.host,
          result.url,
        ])
      )
    ).toStrictEqual(
      Option.some([
        [
          "How deep should a raised bed be?",
          "gardenbeds.example",
          "https://www.gardenbeds.example/depth",
        ],
        [
          "Soil for raised beds",
          "soil.example",
          "https://soil.example/beds?x=1",
        ],
      ])
    );
  });

  it("finds an Executor search's titled results once, with short snippets", () => {
    const search = webSearchOf("executor_call", EXECUTOR_ARGS, EXECUTOR_OUTPUT);
    const results = Option.getOrElse(
      Option.map(search, (found) => found.results),
      () => []
    );

    expect(Option.map(search, (found) => found.queries)).toStrictEqual(
      Option.some(["compost turning"])
    );
    expect(results.map((result) => result.url)).toStrictEqual([
      "https://compost.example/guide",
      "https://mulch.example/",
    ]);
    expect(results[0]?.snippet).toStrictEqual(
      Option.some("Turn the pile every week and keep it damp.")
    );
    expect(
      Option.map(results[1]?.snippet ?? Option.none(), (text) => text.length)
    ).toStrictEqual(Option.some(SNIPPET_LIMIT));
  });

  it("reads nothing from output that lists no results", () => {
    expect(
      webSearchOf("web_search", { query: QUERY }, "Search failed: rate limited")
    ).toStrictEqual(Option.none());
    expect(
      webSearchOf(
        "executor_call",
        { path: "tools.convex.status" },
        EXECUTOR_OUTPUT
      )
    ).toStrictEqual(Option.none());
    expect(
      webSearchOf("read", { path: "a.md" }, EXECUTOR_OUTPUT)
    ).toStrictEqual(Option.none());
  });

  it("reads an Executor call as a search only when every call it makes searches", () => {
    const firecrawlCall = {
      path: "tools.firecrawl.search",
      input: { query: "compost turning" },
    };

    expect(
      executorUrlsOf({ calls: firecrawlCall }, EXECUTOR_OUTPUT)
    ).toStrictEqual(
      Option.some(["https://compost.example/guide", "https://mulch.example/"])
    );
    expect(
      executorUrlsOf(
        {
          calls: [
            firecrawlCall,
            { path: "tools.exa.search", input: { query: "mulch" } },
          ],
        },
        EXECUTOR_OUTPUT
      )
    ).toStrictEqual(
      Option.some(["https://compost.example/guide", "https://mulch.example/"])
    );
    expect(
      executorUrlsOf(
        {
          calls: [
            firecrawlCall,
            {
              path: "tools.github.issues.list",
              input: { repo: "garden/beds" },
            },
          ],
        },
        BATCH_OUTPUT
      )
    ).toStrictEqual(Option.none());
    expect(
      executorUrlsOf(
        { path: "tools.fs.read", input: { path: "notes/search" } },
        EXECUTOR_OUTPUT
      )
    ).toStrictEqual(Option.none());
    expect(
      executorUrlsOf(
        { calls: { path: "tools.fs.read", input: { path: "notes/search" } } },
        EXECUTOR_OUTPUT
      )
    ).toStrictEqual(Option.none());
  });

  it("reads a Links line with no usable link as unreadable, and an empty one as no results", () => {
    expect(
      webSearchOf("web_search", { query: QUERY }, UNUSABLE_LINKS)
    ).toStrictEqual(Option.none());
    expect(
      webSearchOf("web_search", { query: QUERY }, FTP_ONLY_LINKS)
    ).toStrictEqual(Option.none());
    expect(
      Option.map(
        webSearchOf("web_search", { query: QUERY }, EMPTY_LINKS),
        (found) => found.results
      )
    ).toStrictEqual(Option.some([]));
  });

  it("counts a web search's results in its row", () => {
    expect(searchLabel(WEB_SEARCH_OUTPUT, false)).toBe(
      `Search the web for "${QUERY}" · 2 results`
    );
    expect(searchLabel(EMPTY_LINKS, false)).toBe(
      `Search the web for "${QUERY}" · no results`
    );
  });

  it("counts nothing in the row of a failed search or of links it cannot show", () => {
    const plain = `Search the web for "${QUERY}"`;

    expect(searchLabel(WEB_SEARCH_OUTPUT, true)).toBe(plain);
    expect(searchLabel(UNUSABLE_LINKS, false)).toBe(plain);
    expect(searchLabel(FTP_ONLY_LINKS, false)).toBe(plain);
  });

  it.effect("lists each result as a link that opens in a new tab", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SearchHost, {
        name: "web_search",
        args: { query: QUERY },
        output: WEB_SEARCH_OUTPUT,
        isError: false,
      });

      s.expect(Locator.attr("data-tool", "web_search"))
        .toExist()
        .expect(Locator.attr("data-slot", "web-queries"))
        .toHaveText(QUERY)
        .expect(
          HtmlLocator.role("link", { name: /How deep should a raised bed be/u })
        )
        .toHaveAttributes({
          href: "https://www.gardenbeds.example/depth",
          target: "_blank",
          rel: "noopener noreferrer",
        })
        .expect(HtmlLocator.role("link", { name: /Soil for raised beds/u }))
        .toExist()
        .expect(HtmlLocator.role("link", { name: /Old link/u }))
        .toBeAbsent()
        .expect(Locator.attr("data-slot", "web-result-host"))
        .toHaveCount(2);
    })
  );

  it.effect("shows an Executor search's snippets under its links", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SearchHost, {
        name: "executor_call",
        args: EXECUTOR_ARGS,
        output: EXECUTOR_OUTPUT,
        isError: false,
      });

      s.expect(HtmlLocator.role("link", { name: /Compost guide/u }))
        .toHaveAttribute("href", "https://compost.example/guide")
        .expect(Locator.text("Turn the pile every week and keep it damp."))
        .toExist()
        .expect(Locator.attr("data-slot", "web-result-snippet"))
        .toHaveCount(2);
    })
  );

  it.effect(
    "falls back to the generic inspector for output it cannot read",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SearchHost, {
          name: "web_search",
          args: { query: QUERY },
          output: "Search failed: rate limited",
          isError: false,
        });

        s.expect(Locator.attr("data-tool", "generic"))
          .toExist()
          .expect(Locator.text("Search failed: rate limited"))
          .toExist()
          .expect(Locator.attr("data-tool", "web_search"))
          .toBeAbsent();
      })
  );

  it.effect(
    "keeps the generic inspector when no listed link can be shown",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SearchHost, {
          name: "web_search",
          args: { query: QUERY },
          output: FTP_ONLY_LINKS,
          isError: false,
        });

        s.expect(Locator.attr("data-tool", "generic"))
          .toExist()
          .expect(Locator.attr("data-tool", "web_search"))
          .toBeAbsent()
          .expect(Locator.text("No results"))
          .toBeAbsent();
      })
  );

  it.effect("shows an empty Links line as no results", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SearchHost, {
        name: "web_search",
        args: { query: QUERY },
        output: EMPTY_LINKS,
        isError: false,
      });

      s.expect(Locator.attr("data-tool", "web_search"))
        .toExist()
        .expect(Locator.text("No results"))
        .toExist();
    })
  );

  it.effect("shows a failed search as an error, not as results", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SearchHost, {
        name: "web_search",
        args: { query: QUERY },
        output: WEB_SEARCH_OUTPUT,
        isError: true,
      });

      s.expect(Locator.attr("data-slot", "tool-error"))
        .toExist()
        .expect(Locator.attr("data-tool", "web_search"))
        .toBeAbsent();
    })
  );
});
