import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Redacted } from "effect";
import { Component, Query } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import {
  ChangesPanelNoDeps,
  rangeOfScope,
  scopeOfValue,
} from "../src/features/thread/changes/ChangesPanel.ts";
import {
  diffTreeOf,
  diffTreeRows,
  totalStatOf,
} from "../src/features/thread/changes/DiffTree.ts";
import { parseFilePatch } from "../src/features/thread/changes/DiffView.ts";
import {
  PanelRequest,
  PanelTab,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import {
  PanelResize,
  SidePanelEvents,
  SidePanelMessage,
  SidePanelNoDeps,
} from "../src/features/thread/SidePanel.ts";
import { ChangesToggle } from "../src/features/thread/ThreadHeader.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { ChangesQuery, FilePatchQuery } from "../src/queries/ChangesQueries.ts";
import type { ChangedEntry } from "../src/queries/ChangesWire.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";
import { BRAIN_A, THREAD } from "./Fixtures.ts";

const CHANGES_PATH = `/api/threads/${THREAD}/changes`;

const entry = (
  path: string,
  added: number,
  removed: number,
  kind: ChangedEntry["kind"] = "text"
): ChangedEntry => ({
  path,
  kind,
  added: kind === "binary" ? Option.none() : Option.some(added),
  removed: kind === "binary" ? Option.none() : Option.some(removed),
});

const wireFile = (path: string, added: number, removed: number) => ({
  path,
  kind: "text",
  added,
  removed,
});

const MARKS = [
  { turn: 0, at: "2026-12-10T09:00:00.000Z", captured: true, files: 0 },
  { turn: 1, at: "2026-12-10T09:05:00.000Z", captured: true, files: 4 },
  { turn: 2, at: "2026-12-10T09:10:00.000Z", captured: true, files: 1 },
];

const LAST_TURN = {
  checkpoints: MARKS,
  range: { from: 1, to: { _tag: "Checkpoint", turn: 2 } },
  files: [wireFile("beds/south.ts", 2, 1)],
  omittedFiles: 0,
};

const TURN_ONE = {
  checkpoints: MARKS,
  range: { from: 0, to: { _tag: "Checkpoint", turn: 1 } },
  files: [
    wireFile("a.md", 1, 0),
    wireFile("b.md", 1, 0),
    wireFile("tools.txt", 2, 1),
    wireFile("shed/rake.txt", 3, 2),
  ],
  omittedFiles: 0,
};

const TOOLS_PATCH = [
  "diff --git a/tools.txt b/tools.txt",
  "--- a/tools.txt",
  "+++ b/tools.txt",
  "@@ -1,3 +1,4 @@",
  " spade",
  "-rake",
  "+hoe",
  "+trowel",
  " shears",
  "",
].join("\n");

const patchOf = (path: string) => ({
  path,
  kind: "text",
  patch: path === "tools.txt" ? TOOLS_PATCH : "",
  truncated: false,
});

const answer = (request: SeenRequest): unknown => {
  const params = new URLSearchParams(request.search);
  const path = params.get("path");

  if (path !== null) {
    return patchOf(path);
  }

  return params.get("to") === "1" ? TURN_ONE : LAST_TURN;
};

const changesRoute =
  (token: string) =>
  (request: SeenRequest): Option.Option<Response> =>
    request.method === "GET" && request.path === CHANGES_PATH
      ? Option.some(
          Option.contains(request.authorization, `Bearer ${token}`)
            ? Response.json(answer(request))
            : Response.json({ code: "unauthenticated" }, { status: 401 })
        )
      : Option.none();

const brainLayer = Effect.fn("ChangesPanel.brainLayer")(function* (
  seen: Array<SeenRequest>
) {
  const attic = serverOf("attic.example.test", "Attic", "attic-token");
  const dials = yield* Queue.unbounded<Dial>();
  const target: BrainTarget = {
    baseUrl: urlOf(`http://${attic.host}`),
    token: Option.some(Redacted.make(attic.token)),
  };

  attic.routes.push(changesRoute(attic.token));

  return Layer.mergeAll(ChangesQuery.layer, FilePatchQuery.layer).pipe(
    Layer.provideMerge(Query.layer()),
    Layer.provideMerge(
      Layer.succeed(
        BrainAccess,
        BrainAccess.of({
          targetOf: () => Effect.succeed(target),
          report: () => Effect.void,
        })
      )
    ),
    Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, false)),
    Layer.provideMerge(TestHost.layer())
  );
});

const changesRequests = (seen: ReadonlyArray<SeenRequest>) =>
  seen
    .filter((request) => request.path === CHANGES_PATH)
    .map((request) => request.search);

const caption = Locator.attr("data-slot", "changes-caption");

const scopePicker = HtmlLocator.role("combobox", { name: "Changes to show" });

describe("the changed-files tree", () => {
  it("groups paths into folders with summed stats and folds single-child chains", () => {
    const nodes = diffTreeOf([
      entry("src/garden/beds/south.ts", 4, 1),
      entry("src/garden/beds/north.ts", 2, 2),
      entry("src/garden/seeds.bin", 0, 0, "binary"),
      entry("README.md", 1, 0),
      entry("docs/plan10.md", 1, 1),
      entry("docs/plan9.md", 3, 0),
    ]);
    const rows = diffTreeRows(nodes, new Set()).map(({ depth, node }) => [
      depth,
      node._tag,
      node.name,
      node._tag === "Folder" ? [node.stat.added, node.stat.removed] : [],
    ]);

    assert.deepStrictEqual(rows, [
      [0, "Folder", "docs", [4, 1]],
      [1, "File", "plan9.md", []],
      [1, "File", "plan10.md", []],
      [0, "Folder", "src/garden", [6, 3]],
      [1, "Folder", "beds", [6, 3]],
      [2, "File", "north.ts", []],
      [2, "File", "south.ts", []],
      [1, "File", "seeds.bin", []],
      [0, "File", "README.md", []],
    ]);
    assert.deepStrictEqual(
      diffTreeRows(nodes, new Set(["src/garden"])).map(({ node }) => node.name),
      ["docs", "plan9.md", "plan10.md", "src/garden", "README.md"]
    );
    assert.deepStrictEqual(
      totalStatOf([entry("a", 2, 1), entry("b", 0, 0, "binary")]),
      { added: 2, removed: 1 }
    );
  });

  it("numbers a patch's lines from its hunk headers", () => {
    const [hunk] = parseFilePatch(TOOLS_PATCH);

    assert.deepStrictEqual(
      hunk?.lines.map((line) => [
        line.kind,
        Option.getOrNull(line.oldLine),
        Option.getOrNull(line.newLine),
        line.text,
      ]),
      [
        ["context", 1, 1, "spade"],
        ["removed", 2, null, "rake"],
        ["added", null, 2, "hoe"],
        ["added", null, 3, "trowel"],
        ["context", 3, 4, "shears"],
      ]
    );
  });

  it("asks the brain for the range each choice names", () => {
    const ranges = ["last", "turn:2", "thread", "uncommitted", "turn:x"].map(
      (value) =>
        Option.map(scopeOfValue(value), (scope) => rangeOfScope(scope, false))
    );

    assert.deepStrictEqual(ranges, [
      Option.some({
        from: Option.none(),
        to: "latest",
        ignoreWhitespace: false,
      }),
      Option.some({ from: Option.none(), to: "2", ignoreWhitespace: false }),
      Option.some({
        from: Option.some("base"),
        to: "latest",
        ignoreWhitespace: false,
      }),
      Option.some({
        from: Option.some("latest"),
        to: "worktree",
        ignoreWhitespace: false,
      }),
      Option.none(),
    ]);
  });
});

describe("the changes panel", () => {
  it.effect(
    "shows the last turn, asks for a picked turn's range and fetches a file's patch when its row opens",
    () =>
      Effect.gen(function* () {
        const seen: Array<SeenRequest> = [];
        const layer = yield* brainLayer(seen);

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ChangesPanelNoDeps, {
              brainId: BRAIN_A,
              threadId: THREAD,
            });

            yield* play
              .expect(caption)
              .toHaveText("Changes in the folder during turn 2.");

            assert.deepStrictEqual(changesRequests(seen), [
              "?to=latest",
              "?from=1&to=2&path=beds%2Fsouth.ts",
            ]);

            seen.length = 0;

            yield* play.change(scopePicker, "turn:1");
            yield* play
              .expect(caption)
              .toHaveText("Changes in the folder during turn 1.");

            assert.deepStrictEqual(changesRequests(seen), [
              "?to=1",
              "?from=0&to=1&path=shed%2Frake.txt",
              "?from=0&to=1&path=a.md",
              "?from=0&to=1&path=b.md",
            ]);

            seen.length = 0;

            yield* play.click(
              HtmlLocator.role("button", {
                name: "Show the changes to tools.txt",
              })
            );
            yield* play
              .expect(
                Locator.text("trowel").pipe(
                  Locator.inside(Locator.attr("data-diff", "added"))
                )
              )
              .toExist();

            assert.deepStrictEqual(changesRequests(seen), [
              "?from=0&to=1&path=tools.txt",
            ]);
          })
        ).pipe(Effect.provide(layer));
      })
  );
});

describe("opening the changes panel", () => {
  it.effect("asks the side panel for the Changes tab from the header", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ChangesToggle, { threadId: THREAD });

      s.click(HtmlLocator.role("button", { name: "Changes" })).expectExact(
        RequestPanel
      );

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        threadId: THREAD,
        request: PanelRequest.Toggle({ tab: PanelTab.Changes() }),
      });

      s.resolve(RequestPanel, Component.noop);
    })
  );

  it.effect("shows Changes as a tab beside Work and toggles it closed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SidePanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        root: Option.some("/home/gardener/garden"),
        initial: "work",
        keys: "page",
        escapeHeld: false,
      });
      const toggle = SidePanelMessage.GotRequest({
        request: PanelRequest.Toggle({ tab: PanelTab.Changes() }),
      });
      const requests = `panel-requests:"${THREAD}"`;

      s.expectMount(PanelResize())
        .subscription(requests, toggle)
        .emitted(SidePanelEvents.Changed({ panel: "none", maximised: false }))
        .expect(HtmlLocator.role("tab", { name: "Changes" }))
        .toHaveAttribute("aria-selected", "true")
        .expect(HtmlLocator.role("tab"))
        .toHaveCount(2)
        .expect(Locator.attr("data-panel", "changes"))
        .toExist()
        .subscription(requests, toggle)
        .emitted(SidePanelEvents.Changed({ panel: "work", maximised: false }))
        .expect(HtmlLocator.role("tab", { name: "Changes" }))
        .toBeAbsent();
    })
  );
});
