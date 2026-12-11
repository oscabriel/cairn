import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Redacted, Stream } from "effect";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import type { DiffLayout } from "../src/domain/ClientSettings.ts";
import { ComposerInbox, PutInComposer } from "../src/domain/ComposerInbox.ts";
import type { ComposerInsert } from "../src/domain/ComposerInbox.ts";
import {
  ChangesRoom,
  DiffLayoutSetting,
} from "../src/features/thread/changes/ChangesLayout.ts";
import { ChangesPanelNoDeps } from "../src/features/thread/changes/ChangesPanel.ts";
import {
  commentDraftOf,
  rangeLabel,
} from "../src/features/thread/changes/DiffComments.ts";
import { parseFilePatch } from "../src/features/thread/changes/DiffView.ts";
import {
  ChangeReviewComments,
  ReviewComments,
} from "../src/features/thread/changes/ReviewComments.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { ChangesQuery, FilePatchQuery } from "../src/queries/ChangesQueries.ts";
import {
  CommitsQuery,
  ReviewPatchQuery,
  ReviewQuery,
} from "../src/queries/ReviewQueries.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";
import { BRAIN_A, THREAD } from "./Fixtures.ts";

const CHANGES_PATH = `/api/threads/${THREAD}/changes`;

const SOUTH_PATCH = [
  "diff --git a/beds/south.ts b/beds/south.ts",
  "--- a/beds/south.ts",
  "+++ b/beds/south.ts",
  "@@ -1,3 +1,6 @@",
  " spade",
  " rake",
  "+hoe",
  "+trowel",
  "+shears",
  " gloves",
  "",
].join("\n");

const SHED_PATCH = [
  "diff --git a/shed/tools.txt b/shed/tools.txt",
  "--- a/shed/tools.txt",
  "+++ b/shed/tools.txt",
  "@@ -1,3 +1,3 @@",
  " bucket",
  "-old `hose`",
  "+new ```hose```",
  " ladder",
  "@@ -20,2 +20,2 @@",
  "-twine",
  "+wire",
  " stakes",
  "",
].join("\n");

const PATCHES: Readonly<Record<string, string>> = {
  "beds/south.ts": SOUTH_PATCH,
  "shed/tools.txt": SHED_PATCH,
};

const wireFile = (path: string, added: number, removed: number) => ({
  path,
  kind: "text",
  added,
  removed,
});

const LAST_RUN = {
  checkpoints: [
    { turn: 0, at: "2026-12-10T09:00:00.000Z", captured: true, files: 0 },
    { turn: 1, at: "2026-12-10T09:05:00.000Z", captured: true, files: 2 },
  ],
  range: { from: 0, to: { _tag: "Checkpoint", turn: 1 } },
  files: [wireFile("beds/south.ts", 3, 0), wireFile("shed/tools.txt", 2, 2)],
  omittedFiles: 0,
};

const answer = (request: SeenRequest): unknown => {
  const path = new URLSearchParams(request.search).get("path");

  return path === null
    ? LAST_RUN
    : { path, kind: "text", patch: PATCHES[path] ?? "", truncated: false };
};

const changesRoute =
  (token: string) =>
  (request: SeenRequest): Option.Option<Response> =>
    request.method === "GET" &&
    request.path === CHANGES_PATH &&
    Option.contains(request.authorization, `Bearer ${token}`)
      ? Option.some(Response.json(answer(request)))
      : Option.none();

const brainLayer = Effect.fn("DiffComments.brainLayer")(function* (
  layout: DiffLayout
) {
  const attic = serverOf("attic.example.test", "Attic", "attic-token");
  const dials = yield* Queue.unbounded<Dial>();
  const checkpoints = yield* Queue.unbounded<never>();
  const target: BrainTarget = {
    baseUrl: urlOf(`http://${attic.host}`),
    token: Option.some(Redacted.make(attic.token)),
  };

  attic.routes.push(changesRoute(attic.token));

  return Layer.mergeAll(
    PutInComposer.layer,
    ChangeReviewComments.layer,
    ChangesQuery.layer,
    FilePatchQuery.layer,
    ReviewQuery.layer,
    CommitsQuery.layer,
    ReviewPatchQuery.layer,
    CairnUi.ChangedFilesView.toLayer(() => Stream.fromQueue(checkpoints)),
    Layer.succeed(DiffLayoutSetting, Stream.make(layout))
  ).pipe(
    Layer.provideMerge(ReviewComments.layer),
    Layer.provideMerge(ComposerInbox.layer),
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
    Layer.provideMerge(fakeBrainsLayer([attic], [], dials, false)),
    Layer.provideMerge(TestHost.layer())
  );
});

const inFile = (path: string, locator: Locator.Locator) =>
  locator.pipe(Locator.inside(Locator.attr("data-changed-file", path)));

const lineButton = (path: string, label: string) =>
  inFile(path, HtmlLocator.role("button", { name: `Select ${label}` }));

const south = (label: string) => lineButton("beds/south.ts", label);

const button = (name: string) => HtmlLocator.role("button", { name });

const SHIFT_CLICK = {
  button: 0,
  x: 0,
  y: 0,
  shift: true,
  ctrl: false,
  alt: false,
  meta: false,
  pointerId: 1,
  pointerType: "mouse",
};

const tray = Locator.attr("data-slot", "changes-review-comments");

const hasClass = (token: string) =>
  new RegExp(`(^|\\s)${RegExp.escape(token)}(\\s|$)`, "u");

const panelPlay = (hasComposer: boolean) =>
  HtmlPlay.make(ChangesPanelNoDeps, {
    brainId: BRAIN_A,
    threadId: THREAD,
    focus: Option.none(),
    hasComposer,
  });

type PanelPlay = Effect.Success<ReturnType<typeof panelPlay>>;

const comment = Effect.fn("DiffComments.comment")(function* (
  play: PanelPlay,
  path: string,
  from: string,
  to: Option.Option<string>,
  range: string,
  text: string
) {
  yield* play.click(lineButton(path, from));

  if (Option.isSome(to)) {
    yield* play.fire(lineButton(path, to.value), "click", SHIFT_CLICK);
  }

  yield* play.click(inFile(path, button(`Comment on ${range}`)));
  yield* play.type(
    inFile(path, HtmlLocator.role("textbox", { name: `Comment on ${range}` })),
    text
  );
  yield* play.click(inFile(path, button("Comment")));
});

const sentInsert = Effect.fn("DiffComments.sentInsert")(function* () {
  const inbox = yield* ComposerInbox;
  return yield* inbox.inserts(THREAD).pipe(Stream.take(1), Stream.runCollect);
});

const withPanel = <A, E, R>(
  layout: DiffLayout,
  hasComposer: boolean,
  body: (play: PanelPlay) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    const layer = yield* brainLayer(layout);

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const play = yield* panelPlay(hasComposer);

        yield* play
          .expect(inFile("shed/tools.txt", Locator.text("wire")))
          .toExist();

        return yield* body(play);
      })
    ).pipe(Effect.provide(layer));
  });

const reopened = <A, E, R>(body: (play: PanelPlay) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const play = yield* panelPlay(true);

      yield* play
        .expect(inFile("shed/tools.txt", Locator.text("wire")))
        .toExist();

      return yield* body(play);
    })
  );

const insertOf = (text: string): ComposerInsert => ({
  text,
  attachments: [],
  files: [],
  placement: "append",
});

const SOUTH_SECTION = [
  "`beds/south.ts`, lines +3 to +5:",
  "",
  "```diff",
  "+hoe",
  "+trowel",
  "+shears",
  "```",
  "",
  "Keep the hoe by the shed door.",
].join("\n");

const SHED_SECTION = [
  "`shed/tools.txt`, lines 2 to 20:",
  "",
  "````diff",
  "-old `hose`",
  "+new ```hose```",
  " ladder",
  "@@ -20,2 +20,2 @@",
  "-twine",
  "````",
  "",
  "Wire rusts; keep the twine.",
].join("\n");

describe("comments on diff lines", () => {
  it.effect(
    "sends a comment on lines 3 to 5 as a review block naming the path, the range and the quoted lines",
    () =>
      withPanel("unified", true, (play) =>
        Effect.gen(function* () {
          yield* comment(
            play,
            "beds/south.ts",
            "line +3",
            Option.some("line +5"),
            "lines +3 to +5",
            "  Keep the hoe by the shed door.  "
          );

          yield* play
            .expect(
              inFile("beds/south.ts", Locator.attr("data-slot", "diff-comment"))
            )
            .toHaveText(/lines \+3 to \+5.*Keep the hoe by the shed door\./u);
          yield* play
            .expect(Locator.attr("data-slot", "diff-comment-draft"))
            .toBeAbsent();
          yield* play.expect(tray).toHaveText(/1 comment/u);

          yield* play.click(button("Send comments"));

          assert.deepStrictEqual(yield* sentInsert(), [
            insertOf(`**Review comments**\n\n${SOUTH_SECTION}`),
          ]);

          yield* play.expect(tray).toBeAbsent();
          yield* play
            .expect(Locator.attr("data-slot", "diff-comment"))
            .toBeAbsent();
        })
      )
  );

  it.effect(
    "keeps comments not yet sent while the panel is closed and opened again, as a tab switch does",
    () =>
      Effect.gen(function* () {
        const layer = yield* brainLayer("unified");
        yield* Effect.gen(function* () {
          yield* reopened((play) =>
            Effect.gen(function* () {
              yield* comment(
                play,
                "beds/south.ts",
                "line +3",
                Option.some("line +5"),
                "lines +3 to +5",
                "Keep the hoe by the shed door."
              );
              yield* play.expect(tray).toHaveText(/1 comment/u);
            })
          );
          yield* reopened((play) =>
            Effect.gen(function* () {
              yield* play.expect(tray).toHaveText(/1 comment/u);
              yield* play
                .expect(
                  inFile(
                    "beds/south.ts",
                    Locator.attr("data-slot", "diff-comment")
                  )
                )
                .toHaveText(/Keep the hoe by the shed door\./u);
              yield* play.click(button("Send comments"));
            })
          );

          assert.deepStrictEqual(yield* sentInsert(), [
            insertOf(`**Review comments**\n\n${SOUTH_SECTION}`),
          ]);

          yield* reopened((play) => play.expect(tray).toBeAbsent());
        }).pipe(Effect.provide(layer));
      })
  );

  it.effect(
    "gathers comments across files into one block, in the order they were made",
    () =>
      withPanel("unified", true, (play) =>
        Effect.gen(function* () {
          yield* comment(
            play,
            "beds/south.ts",
            "line +3",
            Option.some("line +5"),
            "lines +3 to +5",
            "Keep the hoe by the shed door."
          );
          yield* comment(
            play,
            "shed/tools.txt",
            "line -2",
            Option.some("line -20"),
            "lines 2 to 20",
            "Wire rusts; keep the twine."
          );

          yield* play.expect(tray).toHaveText(/2 comments/u);
          yield* play.click(button("Send comments"));

          assert.deepStrictEqual(yield* sentInsert(), [
            insertOf(
              `**Review comments**\n\n${SOUTH_SECTION}\n\n${SHED_SECTION}`
            ),
          ]);
        })
      )
  );

  it.effect("drops a removed comment from what is sent", () =>
    withPanel("unified", true, (play) =>
      Effect.gen(function* () {
        yield* comment(
          play,
          "beds/south.ts",
          "line +3",
          Option.some("line +5"),
          "lines +3 to +5",
          "Keep the hoe by the shed door."
        );
        yield* comment(
          play,
          "shed/tools.txt",
          "line 21",
          Option.none(),
          "line 21",
          "Drop the stakes."
        );

        yield* play.click(
          button("Remove the comment on beds/south.ts, lines +3 to +5")
        );
        yield* play.expect(tray).toHaveText(/1 comment/u);
        yield* play
          .expect(
            inFile("beds/south.ts", Locator.attr("data-slot", "diff-comment"))
          )
          .toBeAbsent();

        yield* play.click(
          inFile("shed/tools.txt", button("Remove the comment on line 21"))
        );
        yield* play.expect(tray).toBeAbsent();

        yield* comment(
          play,
          "shed/tools.txt",
          "line 21",
          Option.none(),
          "line 21",
          "Drop the stakes."
        );
        yield* play.click(button("Send comments"));

        assert.deepStrictEqual(yield* sentInsert(), [
          insertOf(
            [
              "**Review comments**",
              "",
              "`shed/tools.txt`, line 21:",
              "",
              "```diff",
              " stakes",
              "```",
              "",
              "Drop the stakes.",
            ].join("\n")
          ),
        ]);
      })
    )
  );

  it.effect(
    "leaves no comment when the field is cancelled, by its button or by Escape, and adds none that is blank",
    () =>
      withPanel("unified", true, (play) =>
        Effect.gen(function* () {
          const field = inFile(
            "beds/south.ts",
            HtmlLocator.role("textbox", { name: "Comment on line +4" })
          );

          yield* play.click(lineButton("beds/south.ts", "line +4"));
          yield* play.click(button("Comment on line +4"));
          yield* play.type(field, "   ");
          yield* play.expect(button("Comment")).toBeDisabled();
          yield* play.type(field, "Too many tools.");
          yield* play.click(button("Cancel"));

          yield* play
            .expect(lineButton("beds/south.ts", "line +4"))
            .toHaveAttribute("aria-pressed", "false");
          yield* play
            .expect(Locator.attr("data-slot", "diff-selection"))
            .toBeAbsent();

          yield* play.click(lineButton("beds/south.ts", "line +4"));
          yield* play.click(button("Comment on line +4"));
          yield* play.type(field, "Too many tools.");
          yield* play.keydown(field, "Escape");

          yield* play
            .expect(Locator.attr("data-slot", "diff-comment-draft"))
            .toBeAbsent();
          yield* play
            .expect(Locator.attr("data-slot", "diff-comment"))
            .toBeAbsent();
          yield* play.expect(tray).toBeAbsent();
        })
      )
  );

  it.effect(
    "selects and extends lines from the keyboard, and adds the comment with Cmd or Ctrl+Enter",
    () =>
      withPanel("unified", true, (play) =>
        Effect.gen(function* () {
          yield* play.expect(south("line 1")).toHaveAttribute("tabindex", "0");
          yield* play
            .expect(south("line +3"))
            .toHaveAttribute("tabindex", "-1");

          yield* play.keydown(south("line 1"), "ArrowDown");
          yield* play.expect(south("line 2")).toHaveAttribute("tabindex", "0");
          yield* play
            .expect(south("line 2"))
            .toHaveAttribute("aria-pressed", "false");

          yield* play.click(south("line 2"));
          yield* play.keydown(south("line 2"), "ArrowDown", { shift: true });
          yield* play.keydown(south("line +3"), "ArrowDown", { shift: true });

          for (const label of ["line 2", "line +3", "line +4"]) {
            yield* play
              .expect(south(label))
              .toHaveAttribute("aria-pressed", "true");
          }

          yield* play
            .expect(south("line +5"))
            .toHaveAttribute("aria-pressed", "false");
          yield* play
            .expect(Locator.attr("data-slot", "diff-selection"))
            .toHaveText(/Selected lines 2 to 4/u);

          yield* play.click(button("Comment on lines 2 to 4"));
          yield* play.type(
            HtmlLocator.role("textbox", { name: "Comment on lines 2 to 4" }),
            "Sort these."
          );
          yield* play.keydown(
            HtmlLocator.role("textbox", { name: "Comment on lines 2 to 4" }),
            "Enter",
            { ctrl: true }
          );

          yield* play.expect(tray).toHaveText(/beds\/south\.ts, lines 2 to 4/u);
        })
      )
  );

  it.effect(
    "comments on a line of the split layout, with line numbers a finger can hit, and keeps the tray and the field usable at phone width",
    () =>
      withPanel("split", true, (play) =>
        Effect.gen(function* () {
          yield* play.mounted(ChangesRoom, true);
          yield* play
            .expect(Locator.attr("data-slot", "diff-split-row"))
            .toExist();

          yield* play
            .expect(lineButton("shed/tools.txt", "line -2"))
            .toHaveAttribute(
              "class",
              hasClass("pointer-coarse:min-h-(--hit-target)")
            );
          yield* play.click(lineButton("shed/tools.txt", "line -2"));
          yield* play.fire(
            lineButton("shed/tools.txt", "line +2"),
            "click",
            SHIFT_CLICK
          );
          yield* play.click(button("Comment on line 2"));
          yield* play
            .expect(Locator.attr("data-slot", "diff-comment-actions"))
            .toHaveAttribute("class", hasClass("flex-wrap"));
          yield* play.type(
            HtmlLocator.role("textbox", { name: "Comment on line 2" }),
            "Why the fences?"
          );
          yield* play.click(inFile("shed/tools.txt", button("Comment")));

          yield* play
            .expect(Locator.attr("data-slot", "diff-comment"))
            .toHaveCount(1);
          yield* play
            .expect(HtmlLocator.role("list").pipe(Locator.inside(tray)))
            .toHaveAttribute("class", hasClass("max-h-40"));
          yield* play
            .expect(HtmlLocator.role("list").pipe(Locator.inside(tray)))
            .toHaveAttribute("class", hasClass("overflow-y-auto"));
          yield* play
            .expect(Locator.attr("data-slot", "changes-review-actions"))
            .toHaveAttribute("class", hasClass("flex-wrap"));
        })
      )
  );

  it.effect(
    "offers no line selection and no comments on a thread with no composer",
    () =>
      withPanel("unified", false, (play) =>
        Effect.gen(function* () {
          yield* play
            .expect(inFile("beds/south.ts", Locator.text("hoe")))
            .toExist();
          yield* play
            .expect(HtmlLocator.role("button", { name: /^Select line/u }))
            .toBeAbsent();
          yield* play
            .expect(
              Locator.attr("data-slot", "diff-new-line").pipe(
                Locator.inside(Locator.attr("data-diff", "added"))
              )
            )
            .toHaveCount(5);
        })
      )
  );
});

describe("a comment's range", () => {
  it("labels a range by the new file's numbers, marking a run of one kind", () => {
    const lines = parseFilePatch(SHED_PATCH).flatMap((hunk) => hunk.lines);

    assert.deepStrictEqual(
      [
        rangeLabel(lines.slice(1, 2)),
        rangeLabel(lines.slice(2, 3)),
        rangeLabel(lines.slice(0, 1)),
        rangeLabel(lines.slice(2, 4)),
        rangeLabel([lines[4], lines[1]].flatMap((line) => line ?? [])),
        rangeLabel([]),
      ],
      ["line -2", "line +2", "line 1", "lines 2 to 3", "2 lines", "no line"]
    );
  });

  it("quotes nothing for a blank comment or a selection of notes alone", () => {
    const hunks = parseFilePatch(
      ["@@ -1 +1 @@", "-a", "\\ No newline at end of file", "+b", ""].join("\n")
    );

    assert.isTrue(
      Option.isNone(commentDraftOf(hunks, { anchor: 0, head: 2 }, "  "))
    );
    assert.isTrue(
      Option.isNone(commentDraftOf(hunks, { anchor: 1, head: 1 }, "why"))
    );
    assert.deepStrictEqual(
      commentDraftOf(hunks, { anchor: 2, head: 0 }, " why "),
      Option.some({
        start: 0,
        end: 2,
        range: "line 1",
        excerpt: "-a\n\\ No newline at end of file\n+b",
        text: "why",
      })
    );
  });
});
