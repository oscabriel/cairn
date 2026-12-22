import { CommitId } from "@cairn/domain/aggregates/Checkpoint";
import type { ChangedFiles } from "@cairn/domain/views/ChangedFilesView";
import type { ReviewUnavailable } from "@cairn/domain/wire/Changes";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Redacted, Stream } from "effect";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import type { DiffLayout } from "../src/domain/ClientSettings.ts";
import { ComposerInbox } from "../src/domain/ComposerInbox.ts";
import {
  ChangesRoom,
  DiffLayoutSetting,
  shownLayout,
  SPLIT_MIN_WIDTH,
} from "../src/features/thread/changes/ChangesLayout.ts";
import {
  ChangesPanelNoDeps,
  reviewRangeOfScope,
  scopeOfValue,
  unavailableText,
} from "../src/features/thread/changes/ChangesPanel.ts";
import { pairedLines } from "../src/features/thread/changes/DiffView.ts";
import type { PatchLineKind } from "../src/features/thread/changes/DiffView.ts";
import {
  ChangeReviewComments,
  ReviewComments,
} from "../src/features/thread/changes/ReviewComments.ts";
import { SettingsPageNoDeps } from "../src/pages/SettingsPage.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { ChangesQuery, FilePatchQuery } from "../src/queries/ChangesQueries.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
import {
  CommitsQuery,
  ReviewPatchQuery,
  ReviewQuery,
} from "../src/queries/ReviewQueries.ts";
import { commitsPath, reviewPath } from "../src/queries/ReviewRange.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";
import { AT, BRAIN_A, THREAD } from "./Fixtures.ts";

const CHANGES_PATH = `/api/threads/${THREAD}/changes`;

const BASE = CommitId.make("a".repeat(40));
const HEAD = CommitId.make("b".repeat(40));
const OLDER = "c".repeat(40);

const wireFile = (path: string, added: number, removed: number) => ({
  path,
  kind: "text",
  added,
  removed,
});

const BRANCH = {
  _tag: "Shown",
  source: {
    _tag: "Branch",
    branch: "feature",
    base: "main",
    from: BASE,
    to: HEAD,
  },
  files: [wireFile("beds/south.ts", 2, 1)],
  omittedFiles: 0,
};

const COMMITS = {
  _tag: "Listed",
  commits: [
    { sha: HEAD, subject: "Add a third bed", at: "2026-12-10T09:05:00.000Z" },
    { sha: OLDER, subject: "Plant the beds", at: "2026-12-10T09:00:00.000Z" },
  ],
  truncated: false,
};

const OLDER_COMMIT = {
  _tag: "Shown",
  source: {
    _tag: "Commit",
    sha: OLDER,
    subject: "Plant the beds",
    parent: null,
  },
  files: [wireFile("beds/north.ts", 3, 0)],
  omittedFiles: 0,
};

const NO_COMMIT = {
  _tag: "Unavailable",
  reason: "no_commit",
  branch: null,
  base: null,
};

const SOUTH_PATCH = [
  "diff --git a/beds/south.ts b/beds/south.ts",
  "--- a/beds/south.ts",
  "+++ b/beds/south.ts",
  "@@ -1,3 +1,4 @@",
  " spade",
  "-rake",
  "+hoe",
  "+trowel",
  " shears",
  "",
].join("\n");

const NORTH_PATCH = [
  "diff --git a/beds/north.ts b/beds/north.ts",
  "--- /dev/null",
  "+++ b/beds/north.ts",
  "@@ -0,0 +1,3 @@",
  "+kale",
  "+chard",
  "+leek",
  "",
].join("\n");

interface FakeReview {
  branch: unknown;
  commits: unknown;
}

const answer = (review: FakeReview, request: SeenRequest): unknown => {
  const params = new URLSearchParams(request.search);
  const scope = params.get("scope");
  const path = params.get("path");

  if (path !== null) {
    return {
      path,
      kind: "text",
      patch: path === "beds/south.ts" ? SOUTH_PATCH : NORTH_PATCH,
      truncated: false,
    };
  }

  if (scope === "commits") {
    return review.commits;
  }

  return scope === "commit" ? OLDER_COMMIT : review.branch;
};

const reviewRoute =
  (token: string, review: FakeReview) =>
  (request: SeenRequest): Option.Option<Response> =>
    request.method === "GET" && request.path === CHANGES_PATH
      ? Option.some(
          Option.contains(request.authorization, `Bearer ${token}`)
            ? Response.json(answer(review, request))
            : Response.json({ code: "unauthenticated" }, { status: 401 })
        )
      : Option.none();

const checkpointsUpTo = (turn: number) => ({
  state: Option.some<ChangedFiles>({
    origin: Option.none(),
    baseline: Option.none(),
    turns: Array.from({ length: turn + 1 }, (_, index) => ({
      turn: index,
      runId: Option.none(),
      at: AT,
      capture: { _tag: "Failed", reason: "timed_out", detail: Option.none() },
    })),
  }),
  cursor: turn + 1,
});

type CheckpointSnapshot = ReturnType<typeof checkpointsUpTo>;

const brainLayer = Effect.fn("ReviewScopes.brainLayer")(function* (
  seen: Array<SeenRequest>,
  review: FakeReview,
  checkpoints: Queue.Queue<CheckpointSnapshot>,
  layout: DiffLayout
) {
  const attic = serverOf("attic.example.test", "Attic", "attic-token");
  const dials = yield* Queue.unbounded<Dial>();
  const target: BrainTarget = {
    baseUrl: urlOf(`http://${attic.host}`),
    token: Option.some(Redacted.make(attic.token)),
  };

  attic.routes.push(reviewRoute(attic.token, review));

  return Layer.mergeAll(
    ChangeReviewComments.layer.pipe(
      Layer.provideMerge(ReviewComments.layer),
      Layer.provide(ComposerInbox.layer)
    ),
    ChangesQuery.layer,
    FilePatchQuery.layer,
    ReviewQuery.layer,
    CommitsQuery.layer,
    ReviewPatchQuery.layer,
    CairnUi.ChangedFilesView.toLayer(() => Stream.fromQueue(checkpoints)),
    Layer.succeed(DiffLayoutSetting, Stream.make(layout))
  ).pipe(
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

const reviewRequests = (seen: ReadonlyArray<SeenRequest>) =>
  seen
    .filter((request) => request.path === CHANGES_PATH)
    .map((request) => request.search);

const caption = Locator.attr("data-slot", "changes-caption");

const notice = Locator.attr("data-slot", "changes-notice");

const scopePicker = HtmlLocator.role("combobox", { name: "Changes to show" });

const diffOf = (path: string) =>
  Locator.attr("data-slot", "diff").pipe(
    Locator.inside(Locator.attr("data-changed-file", path))
  );

const side = (which: "old" | "new", kind: string) =>
  Locator.attr("data-side", which).pipe(
    Locator.and(Locator.attr("data-diff", kind))
  );

const indexOf = (line: Option.Option<{ readonly index: number }>) =>
  Option.match(line, { onNone: () => "-", onSome: ({ index }) => index });

const gutter = (slot: string, kind: string) =>
  Locator.attr("data-slot", slot).pipe(
    Locator.inside(Locator.attr("data-diff", kind))
  );

describe("review scope values", () => {
  it("reads the branch, the commit list and one commit from the picker, and names their ranges", () => {
    const scopes = [
      "branch",
      "commits",
      `commit:${HEAD}`,
      "commit:HEAD",
      `commit:${HEAD.slice(0, 7)}`,
    ].map((value) => Option.map(scopeOfValue(value), (scope) => scope._tag));

    assert.deepStrictEqual(scopes, [
      Option.some("Branch"),
      Option.some("Commits"),
      Option.some("Commit"),
      Option.none(),
      Option.none(),
    ]);
    assert.deepStrictEqual(
      ["branch", `commit:${HEAD}`, "commits", "last"].map((value) =>
        Option.flatMap(scopeOfValue(value), (scope) =>
          Option.map(reviewRangeOfScope(scope, true), (range) =>
            reviewPath(THREAD, range, Option.none())
          )
        )
      ),
      [
        Option.some(`${CHANGES_PATH}?scope=branch&whitespace=ignore`),
        Option.some(
          `${CHANGES_PATH}?scope=commit&sha=${HEAD}&whitespace=ignore`
        ),
        Option.none(),
        Option.none(),
      ]
    );
    assert.strictEqual(
      reviewPath(
        THREAD,
        {
          target: {
            _tag: "Branch",
            pins: Option.some({ from: BASE, to: HEAD }),
          },
          ignoreWhitespace: false,
        },
        Option.some("beds/south.ts")
      ),
      `${CHANGES_PATH}?scope=branch&from=${BASE}&to=${HEAD}&path=beds%2Fsouth.ts`
    );
    assert.strictEqual(commitsPath(THREAD), `${CHANGES_PATH}?scope=commits`);
  });

  it("says in a sentence why a branch or commit list has nothing to show", () => {
    const cases: ReadonlyArray<ReviewUnavailable> = [
      {
        _tag: "Unavailable",
        reason: "no_commit",
        branch: Option.none(),
        base: Option.none(),
      },
      {
        _tag: "Unavailable",
        reason: "detached",
        branch: Option.none(),
        base: Option.none(),
      },
      {
        _tag: "Unavailable",
        reason: "on_base",
        branch: Option.some("main"),
        base: Option.some("main"),
      },
      {
        _tag: "Unavailable",
        reason: "no_base",
        branch: Option.some("feature"),
        base: Option.some("gone"),
      },
    ];

    assert.deepStrictEqual(cases.map(unavailableText), [
      "This folder's repository has no commit yet, so there is no branch or commit to show. Uncommitted shows what the folder holds.",
      "HEAD is detached, so there is no branch to compare with a base, and no branch commits to list.",
      "This folder is on main, the base branch itself, so there is no branch to compare and no branch commits to list.",
      "feature has no base to compare with: its base branch gone is not in this repository.",
    ]);
  });
});

describe("the split layout", () => {
  it("pairs a run of removed lines with the added lines after it and keeps context on both sides", () => {
    const kinds: ReadonlyArray<PatchLineKind> = [
      "context",
      "removed",
      "removed",
      "added",
      "context",
      "added",
      "note",
    ];
    const lines = kinds.map((kind, index) => ({ kind, index }));
    assert.deepStrictEqual(
      pairedLines(lines).map((pair) => [indexOf(pair.old), indexOf(pair.new)]),
      [
        [0, 0],
        [1, 3],
        [2, "-"],
        [4, 4],
        ["-", 5],
        ["-", 6],
      ]
    );
  });

  it("falls back to unified below the width a split needs", () => {
    assert.deepStrictEqual(
      [
        shownLayout("split", true),
        shownLayout("split", false),
        shownLayout("unified", true),
      ],
      ["split", "unified", "unified"]
    );
    assert.isTrue(SPLIT_MIN_WIDTH > 390);
  });
});

describe("the changes panel's branch and commit scopes", () => {
  it.effect(
    "shows the branch against its base and pins a file's patch to the commits it listed",
    () =>
      Effect.gen(function* () {
        const seen: Array<SeenRequest> = [];
        const review: FakeReview = { branch: BRANCH, commits: COMMITS };
        const checkpoints = yield* Queue.unbounded<CheckpointSnapshot>();
        const layer = yield* brainLayer(seen, review, checkpoints, "unified");

        yield* Queue.offer(checkpoints, checkpointsUpTo(1));

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ChangesPanelNoDeps, {
              brainId: BRAIN_A,
              threadId: THREAD,
              focus: Option.none(),
              hasComposer: true,
            });

            seen.length = 0;
            yield* play.change(scopePicker, "branch");
            yield* play
              .expect(caption)
              .toHaveText(
                "Commits on feature since it left main, from aaaaaaa to bbbbbbb."
              );
            yield* play
              .expect(
                HtmlLocator.role("option", { name: "Run 1, not captured" })
              )
              .toExist();
            yield* play
              .expect(
                Locator.text("trowel").pipe(
                  Locator.inside(Locator.attr("data-diff", "added"))
                )
              )
              .toExist();

            assert.deepStrictEqual(reviewRequests(seen), [
              "?scope=branch",
              `?scope=branch&from=${BASE}&to=${HEAD}&path=beds%2Fsouth.ts`,
            ]);

            seen.length = 0;
            review.branch = {
              ...BRANCH,
              files: [...BRANCH.files, wireFile("beds/north.ts", 3, 0)],
            };
            yield* Queue.offer(checkpoints, checkpointsUpTo(2));
            yield* Effect.yieldNow;
            yield* play
              .expect(
                HtmlLocator.role("button", {
                  name: "Show the changes to beds/north.ts",
                })
              )
              .toExist();

            assert.deepStrictEqual(reviewRequests(seen), [
              "?scope=branch",
              `?scope=branch&from=${BASE}&to=${HEAD}&path=beds%2Fnorth.ts`,
            ]);

            seen.length = 0;
            review.branch = NO_COMMIT;
            yield* play.click(
              HtmlLocator.role("button", { name: "Refresh the changes" })
            );
            yield* play
              .expect(notice)
              .toHaveText(
                "This folder's repository has no commit yet, so there is no branch or commit to show. Uncommitted shows what the folder holds."
              );
            yield* play.expect(scopePicker).toHaveValue("branch");

            assert.deepStrictEqual(reviewRequests(seen), ["?scope=branch"]);
          })
        ).pipe(Effect.provide(layer));
      })
  );

  it.effect(
    "lists the commits, opens one with its subject and goes back to the list",
    () =>
      Effect.gen(function* () {
        const seen: Array<SeenRequest> = [];
        const review: FakeReview = { branch: BRANCH, commits: COMMITS };
        const checkpoints = yield* Queue.unbounded<CheckpointSnapshot>();
        const layer = yield* brainLayer(seen, review, checkpoints, "unified");

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ChangesPanelNoDeps, {
              brainId: BRAIN_A,
              threadId: THREAD,
              focus: Option.none(),
              hasComposer: true,
            });

            seen.length = 0;
            yield* play.change(scopePicker, "commits");
            yield* play
              .expect(Locator.attr("data-slot", "changes-commits"))
              .toHaveText(/Add a third bed.*bbbbbbb.*Plant the beds.*ccccccc/u);

            yield* play.click(
              HtmlLocator.role("button", {
                name: "Show commit ccccccc: Plant the beds",
              })
            );
            yield* play
              .expect(caption)
              .toHaveText(
                "Commit ccccccc, the first in this repository: Plant the beds"
              );
            yield* play.expect(scopePicker).toHaveValue(`commit:${OLDER}`);
            yield* play
              .expect(
                Locator.text("chard").pipe(
                  Locator.inside(Locator.attr("data-diff", "added"))
                )
              )
              .toExist();

            assert.deepStrictEqual(reviewRequests(seen), [
              "?scope=commits",
              `?scope=commit&sha=${OLDER}`,
              `?scope=commit&sha=${OLDER}&path=beds%2Fnorth.ts`,
            ]);

            yield* play.click(
              HtmlLocator.role("button", { name: "All commits" })
            );
            yield* play.expect(scopePicker).toHaveValue("commits");
            yield* play
              .expect(Locator.attr("data-slot", "changes-commits"))
              .toExist();

            review.commits = NO_COMMIT;
            yield* play.click(
              HtmlLocator.role("button", { name: "Refresh the changes" })
            );
            yield* play.expect(notice).toHaveText(/has no commit yet/u);
          })
        ).pipe(Effect.provide(layer));
      })
  );

  it.effect(
    "shows old and new side by side when the setting is split and the panel is wide, numbering each side",
    () =>
      Effect.gen(function* () {
        const seen: Array<SeenRequest> = [];
        const checkpoints = yield* Queue.unbounded<CheckpointSnapshot>();
        const layer = yield* brainLayer(
          seen,
          { branch: BRANCH, commits: COMMITS },
          checkpoints,
          "split"
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ChangesPanelNoDeps, {
              brainId: BRAIN_A,
              threadId: THREAD,
              focus: Option.none(),
              hasComposer: true,
            });

            yield* play.change(scopePicker, "branch");
            yield* play
              .expect(diffOf("beds/south.ts"))
              .toHaveAttribute("data-layout", "unified");
            yield* play.mounted(ChangesRoom, true);
            yield* play
              .expect(diffOf("beds/south.ts"))
              .toHaveAttribute("data-layout", "split");
            yield* play
              .expect(Locator.attr("data-slot", "diff-split-row"))
              .toHaveCount(4);
            yield* play.expect(side("old", "removed")).toHaveText("2-rake");
            yield* play.expect(side("new", "added")).toHaveCount(2);
            yield* play.expect(side("old", "empty")).toHaveCount(1);
            yield* play.expect(side("new", "empty")).toBeAbsent();
            yield* play
              .expect(Locator.attr("data-slot", "changes-layout-note"))
              .toBeAbsent();
          })
        ).pipe(Effect.provide(layer));
      })
  );

  it.effect(
    "keeps a split setting unified in a narrow panel and says so, and numbers both sides in unified",
    () =>
      Effect.gen(function* () {
        const seen: Array<SeenRequest> = [];
        const checkpoints = yield* Queue.unbounded<CheckpointSnapshot>();
        const layer = yield* brainLayer(
          seen,
          { branch: BRANCH, commits: COMMITS },
          checkpoints,
          "split"
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ChangesPanelNoDeps, {
              brainId: BRAIN_A,
              threadId: THREAD,
              focus: Option.none(),
              hasComposer: true,
            });

            yield* play.change(scopePicker, "branch");
            yield* play.mounted(ChangesRoom, false);
            yield* play
              .expect(diffOf("beds/south.ts"))
              .toHaveAttribute("data-layout", "unified");
            yield* play
              .expect(Locator.attr("data-slot", "changes-layout-note"))
              .toHaveText(
                "Split diffs need a wider panel, so these are unified."
              );
            yield* play
              .expect(gutter("diff-old-line", "removed"))
              .toHaveText("2");
            yield* play
              .expect(gutter("diff-new-line", "removed"))
              .toHaveText("");
            yield* play
              .expect(gutter("diff-old-line", "context"))
              .toHaveCount(2);
            yield* play.expect(gutter("diff-new-line", "added")).toHaveCount(2);
            yield* play.expect(Locator.attr("data-side")).toBeAbsent();
          })
        ).pipe(Effect.provide(layer));
      })
  );
});

describe("the diff layout setting", () => {
  it.effect(
    "is offered in This browser and saved when picked, leaving the app to hear the saved settings once",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SettingsPageNoDeps, {
          brainId: BRAIN_A,
          brainUrl: "https://attic.example",
          brainName: "Attic",
          clientSettings: DEFAULT_SETTINGS,
        });
        s.keepPending("settings").keepPending("executor");

        s.expect(HtmlLocator.role("group", { name: "Diff layout" }))
          .toHaveText(/Unified.*Split/u)
          .expect(HtmlLocator.role("button", { name: "Unified" }))
          .toHaveAttribute("aria-pressed", "true")
          .click(HtmlLocator.role("button", { name: "Split" }))
          .expectExact(SaveClientSettings);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { diffLayout: "split" },
        });

        s.resolve(SaveClientSettings, {
          ...DEFAULT_SETTINGS,
          diffLayout: "split",
        }).check((current) => {
          assert.deepStrictEqual(current.emitted, []);
        });
      })
  );
});
