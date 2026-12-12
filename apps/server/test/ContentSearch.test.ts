import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Predicate } from "effect";

import {
  CONTENT_LINE_LIMIT,
  ContentSearch,
  patternOf,
  rgMatchOf,
  SearchWithRipgrep,
} from "../src/workspace/ContentSearch.ts";
import type { ContentQuery } from "../src/workspace/ContentSearch.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  send,
  withApi,
} from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const SearchLayer = ContentSearch.layer.pipe(Layer.provide(NodeServices.layer));

const E2E_LIMIT = testLimit(120_000);

const plain = (text: string, limit = 50): ContentQuery => ({
  text,
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  limit,
});

const garden = Effect.gen(function* () {
  const dir = yield* tempDir("cairn-content-search-");
  const root = path.join(dir, "project");
  const outside = path.join(dir, "outside");

  mkdirSync(path.join(root, "src"), { recursive: true });
  mkdirSync(path.join(root, "build"));
  mkdirSync(outside);
  execFileSync("git", ["init", "--quiet", root]);
  writeFileSync(path.join(root, ".gitignore"), "build/\n");
  writeFileSync(
    path.join(root, "src", "beds.ts"),
    "export const beds = 3;\nconst plantSeedlings = () => beds;\n"
  );
  writeFileSync(
    path.join(root, "notes.md"),
    "# Notes\n\nWater, then plantSeedlings at dusk.\n"
  );
  writeFileSync(
    path.join(root, "build", "beds.js"),
    "const plantSeedlings = 1;\n"
  );
  writeFileSync(path.join(outside, "far.ts"), "plantSeedlings far away\n");
  symlinkSync(outside, path.join(root, "linked"));
  symlinkSync(path.join(outside, "far.ts"), path.join(root, "far-link.ts"));

  return root;
});

const pathsAndLines = (
  matches: ReadonlyArray<{ readonly path: string; readonly line: number }>
) => matches.map((match) => `${match.path}:${String(match.line)}`);

const engines = [
  { name: "ripgrep", ripgrep: true },
  { name: "the bounded scan", ripgrep: false },
] as const;

const searchedWith =
  (ripgrep: boolean) => (root: string, query: ContentQuery) =>
    Effect.gen(function* () {
      const search = yield* ContentSearch;

      return yield* search.search(root, query);
    }).pipe(Effect.provideService(SearchWithRipgrep, ripgrep));

const rgLine = (text: string, start: number, end: number) =>
  JSON.stringify({
    type: "match",
    data: {
      path: { text: "./src/é.ts" },
      lines: { text: `${text}\n` },
      line_number: 4,
      absolute_offset: 0,
      submatches: [{ match: { text: "x" }, start, end }],
    },
  });

describe("content search", () => {
  describe.each(engines)("with $name", (engine) => {
    const searched = searchedWith(engine.ripgrep);

    it.live(
      "finds a phrase with its path, line and place in the line, and skips ignored files",
      () =>
        Effect.gen(function* () {
          const root = yield* garden;
          const found = yield* searched(root, plain("plantseedlings"));

          assert.deepStrictEqual(pathsAndLines(found.matches), [
            "notes.md:3",
            "src/beds.ts:2",
          ]);
          assert.deepStrictEqual(found.matches[1], {
            path: "src/beds.ts",
            line: 2,
            text: "const plantSeedlings = () => beds;",
            ranges: [{ start: 6, end: 20 }],
          });
          assert.isFalse(found.truncated);
        }).pipe(Effect.provide(SearchLayer))
    );

    it.live("never reads through a link that leads outside the folder", () =>
      Effect.gen(function* () {
        const root = yield* garden;
        const found = yield* searched(root, plain("far away"));

        assert.deepStrictEqual(found.matches, []);
      }).pipe(Effect.provide(SearchLayer))
    );

    it.live("stops at the cap and says the list was cut", () =>
      Effect.gen(function* () {
        const root = yield* garden;

        writeFileSync(
          path.join(root, "src", "many.ts"),
          Array.from({ length: 30 }, (_, index) => `bed ${String(index)}`)
            .join("\n")
            .concat("\n")
        );

        const found = yield* searched(root, plain("bed ", 5));

        assert.strictEqual(found.matches.length, 5);
        assert.isTrue(found.truncated);
      }).pipe(Effect.provide(SearchLayer))
    );

    it.live(
      "matches case, whole words and regular expressions when asked",
      () =>
        Effect.gen(function* () {
          const root = yield* garden;
          const cased = yield* searched(root, {
            ...plain("PlantSeedlings"),
            caseSensitive: true,
          });
          const whole = yield* searched(root, {
            ...plain("bed"),
            wholeWord: true,
          });
          const pattern = yield* searched(root, {
            ...plain(String.raw`beds = \d`),
            regex: true,
          });

          assert.deepStrictEqual(cased.matches, []);
          assert.deepStrictEqual(pathsAndLines(whole.matches), []);
          assert.deepStrictEqual(
            pathsAndLines(pattern.matches),
            engine.ripgrep ? ["src/beds.ts:1"] : []
          );
        }).pipe(Effect.provide(SearchLayer))
    );

    it.live(
      "searches a pattern ripgrep cannot run as plain text, and never backtracks on the brain's thread",
      () =>
        Effect.gen(function* () {
          const root = yield* garden;

          writeFileSync(
            path.join(root, "src", "edge.ts"),
            `const look = "beds(?=3)";\nconst slow = "${"a".repeat(40)}b";\n`
          );

          const lookahead = yield* searched(root, {
            ...plain("beds(?=3)"),
            regex: true,
          });
          const backtracking = yield* searched(root, {
            ...plain("(a+)+c"),
            regex: true,
          });

          assert.deepStrictEqual(pathsAndLines(lookahead.matches), [
            "src/edge.ts:1",
          ]);
          assert.deepStrictEqual(backtracking.matches, []);
        }).pipe(Effect.provide(SearchLayer)),
      testLimit(10_000)
    );
  });

  it.effect("refuses an empty query and a pattern it cannot read", () =>
    Effect.gen(function* () {
      const empty = yield* Effect.flip(patternOf(plain("")));
      const broken = yield* Effect.flip(
        patternOf({ ...plain("beds("), regex: true })
      );
      const literal = yield* patternOf(plain("beds("));

      assert.strictEqual(empty.reason, "empty_query");
      assert.strictEqual(broken.reason, "bad_pattern");
      assert.isTrue(literal.test("const beds(1)"));
    })
  );

  it("counts ripgrep's byte offsets as the line's characters and cuts long lines", () => {
    const long = `${"a".repeat(CONTENT_LINE_LIMIT + 10)}needle`;

    assert.deepStrictEqual(
      rgMatchOf(rgLine("café bed", 6, 9)),
      Option.some({
        path: "src/é.ts",
        line: 4,
        text: "café bed",
        ranges: [{ start: 5, end: 8 }],
      })
    );
    assert.deepStrictEqual(
      Option.map(
        rgMatchOf(rgLine(long, long.length - 6, long.length)),
        (match) => ({
          length: match.text.length,
          ranges: match.ranges,
        })
      ),
      Option.some({ length: CONTENT_LINE_LIMIT, ranges: [] })
    );
    assert.isTrue(Option.isNone(rgMatchOf('{"type":"begin","data":{}}')));
  });

  it(
    "reads a long line with many hits without converting the hits it cuts",
    () => {
      const line = "e".repeat(1024 * 1024);
      const hits = Array.from({ length: line.length / 8 }, (_, index) => ({
        match: { text: "e" },
        start: index * 8,
        end: index * 8 + 1,
      }));
      const json = JSON.stringify({
        type: "match",
        data: {
          path: { text: "./dist/app.min.js" },
          lines: { text: `${line}\n` },
          line_number: 1,
          absolute_offset: 0,
          submatches: hits,
        },
      });

      assert.deepStrictEqual(
        Option.map(rgMatchOf(json), (match) => ({
          length: match.text.length,
          ranges: match.ranges.length,
          last: match.ranges.at(-1),
        })),
        Option.some({
          length: CONTENT_LINE_LIMIT,
          ranges: CONTENT_LINE_LIMIT / 8,
          last: { start: CONTENT_LINE_LIMIT - 8, end: CONTENT_LINE_LIMIT - 7 },
        })
      );
    },
    testLimit(5_000)
  );
});

const fieldOf = (body: unknown, field: string): unknown =>
  Predicate.hasProperty(body, field) ? body[field] : undefined;

describe("content search over the thread's files route", () => {
  it.live(
    "answers a device with matches, refuses a bad pattern and a stranger",
    () =>
      Effect.gen(function* () {
        const root = yield* garden;
        const dataDir = path.join(path.dirname(root), "brain");
        const ids = {
          projectId: ProjectId.make("p-content-search"),
          threadId: ThreadId.make("t-content-search"),
        };
        const brain = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(brain, "Search laptop");
        const contents = `${brain.server.baseUrl}/api/threads/${ids.threadId}/files/contents`;

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId: ids.projectId,
              title: Title.make("Garden"),
              root,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              {
                threadId: ids.threadId,
                projectId: ids.projectId,
                launch: {
                  title: Option.none(),
                  model: Option.some(FAUX_MODEL),
                  workspace: {
                    _tag: "ProjectCheckout",
                    branch: Option.none(),
                    path: Option.none(),
                  },
                  modeCeiling: "full-access",
                  permissions: { mode: "full-access", allow: [] },
                  budget: NO_LIMIT_BUDGET,
                },
              },
              { consistency: "strong" }
            );
          })
        );

        const found = yield* eventually(
          "the thread's folder to be known",
          send(`${contents}?q=plantSeedlings&case=1&limit=1`, {
            headers: bearer(device.token),
          }),
          (reply) => reply.status === 200
        );
        const broken = yield* send(`${contents}?q=beds(&regex=1`, {
          headers: bearer(device.token),
        });
        const stranger = yield* send(`${contents}?q=beds`);

        expect({
          found: found.body,
          broken: [broken.status, fieldOf(broken.body, "code")],
          stranger: stranger.status,
        }).toStrictEqual({
          found: {
            matches: [
              {
                path: "notes.md",
                line: 3,
                text: "Water, then plantSeedlings at dusk.",
                ranges: [{ start: 12, end: 26 }],
              },
            ],
            truncated: true,
          },
          broken: [400, "bad_pattern"],
          stranger: 401,
        });
      }),
    E2E_LIMIT
  );
});
