import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Stream } from "effect";

import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  BASH,
  EDIT_FILE,
  GLOB,
  GREP,
  MAX_OUTPUT_BYTES,
  MAX_OUTPUT_LINES,
  READ_FILE,
  sanitizedEnvironment,
  truncateBytes,
  truncateOutput,
  WRITE_FILE,
} from "../src/tools/CodingTools.ts";
import {
  permissionsOf,
  request,
  runTurn,
  settle,
  specOf,
  startKit,
  textTurn,
  toolResultTexts,
  toolTurn,
  thread,
} from "./PiTestKit.ts";

const open = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  dir: string
) {
  return yield* pi.createConversation(
    specOf(threadId, dir, permissionsOf("full-access"), "scratch")
  );
});

const isAlive = (pid: number): boolean => {
  const probe = Effect.runSync(
    Effect.exit(
      Effect.try({
        try: () => process.kill(pid, 0),
        catch: () => "gone",
      })
    )
  );

  return probe._tag === "Success";
};

const byteLength = (text: string | undefined): number =>
  new TextEncoder().encode(text ?? "").length;

const SECRET_NAMES = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CAIRN_PEER_TOKEN",
] as const;

const withSecretEnvironment = Effect.acquireRelease(
  Effect.sync(() => {
    const before = SECRET_NAMES.map((name) => [name, process.env[name]]);

    for (const name of SECRET_NAMES) {
      process.env[name] = `leaked-${name.toLowerCase()}`;
    }

    process.env.CAIRN_VISIBLE_SETTING = "visible-value";

    return before;
  }),
  (before) =>
    Effect.sync(() => {
      for (const [name, value] of before) {
        if (name !== undefined) {
          if (value === undefined) {
            Reflect.deleteProperty(process.env, name);
          } else {
            process.env[name] = value;
          }
        }
      }

      Reflect.deleteProperty(process.env, "CAIRN_VISIBLE_SETTING");
    })
);

const seedOutside = (dir: string) => {
  const outside = mkdtempSync(path.join(tmpdir(), "cairn-outside-"));

  writeFileSync(path.join(outside, "secret.txt"), "needle outside secret\n");
  symlinkSync(outside, path.join(dir, "linkdir"));
  symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "linkfile"));
  symlinkSync(path.join(outside, "planted.txt"), path.join(dir, "dangling"));

  return outside;
};

describe("CodingTools", () => {
  it.effect("writes, reads a slice of, and edits a file", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_files");

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([
          [WRITE_FILE, { path: "notes/a.txt", content: "one\ntwo\nthree\n" }],
        ]),
        toolTurn([[READ_FILE, { path: "notes/a.txt", offset: 2, limit: 1 }]]),
        toolTurn([
          [EDIT_FILE, { path: "notes/a.txt", oldText: "two", newText: "2" }],
        ]),
        toolTurn([
          [
            EDIT_FILE,
            { path: "notes/a.txt", oldText: "missing", newText: "x" },
          ],
        ]),
        textTurn("done"),
      ]);

      const texts = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "edit")
      );

      assert.strictEqual(texts.length, 4);
      assert.include(texts[1], "two");
      assert.notInclude(texts[1], "three");
      assert.strictEqual(
        readFileSync(path.join(kit.dir, "notes/a.txt"), "utf-8"),
        "one\n2\nthree\n"
      );
      assert.include(texts[3], "no occurrence");
    }).pipe(Effect.scoped)
  );

  it.effect("refuses paths outside the working directory", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_scope");

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([[READ_FILE, { path: "../../etc/passwd" }]]),
        textTurn("refused"),
      ]);

      const [text] = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "read")
      );

      assert.include(text, "outside");
    }).pipe(Effect.scoped)
  );

  it.effect("refuses symlinks that lead outside the working directory", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_links");
      const outside = seedOutside(kit.dir);

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([
          [WRITE_FILE, { path: "linkdir/new.txt", content: "escaped" }],
          [WRITE_FILE, { path: "dangling", content: "escaped" }],
          [
            EDIT_FILE,
            { path: "linkfile", oldText: "needle", newText: "edited" },
          ],
          [READ_FILE, { path: "linkfile" }],
          [READ_FILE, { path: "linkdir/secret.txt" }],
          [GLOB, { pattern: "*.txt", path: "linkdir" }],
          [GREP, { pattern: "needle", path: "linkdir" }],
          [GREP, { pattern: "needle" }],
          [GLOB, { pattern: "**/*" }],
        ]),
        textTurn("refused"),
      ]);

      const texts = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "escape")
      );

      assert.strictEqual(texts.length, 9);

      for (const text of texts.slice(0, 7)) {
        assert.include(text, "outside the working directory");
      }

      assert.notInclude(texts[7], "secret");
      assert.notInclude(texts[8], "secret");
      assert.isFalse(existsSync(path.join(outside, "new.txt")));
      assert.isFalse(existsSync(path.join(outside, "planted.txt")));
      assert.strictEqual(
        readFileSync(path.join(outside, "secret.txt"), "utf-8"),
        "needle outside secret\n"
      );
    }).pipe(Effect.scoped)
  );

  it.effect("accepts names that only start with two dots", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_dots");

      mkdirSync(path.join(kit.dir, "inner"), { recursive: true });
      symlinkSync(path.join(kit.dir, "inner"), path.join(kit.dir, "innerlink"));

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([
          [WRITE_FILE, { path: "..hidden/a.txt", content: "dots\n" }],
          [WRITE_FILE, { path: "innerlink/b.txt", content: "linked\n" }],
        ]),
        toolTurn([[READ_FILE, { path: "..hidden/a.txt" }]]),
        textTurn("written"),
      ]);

      const texts = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "dots")
      );

      assert.include(texts[0], "Wrote");
      assert.include(texts[1], "Wrote");
      assert.include(texts[2], "dots");
      assert.strictEqual(
        readFileSync(path.join(kit.dir, "..hidden/a.txt"), "utf-8"),
        "dots\n"
      );
      assert.strictEqual(
        readFileSync(path.join(kit.dir, "inner/b.txt"), "utf-8"),
        "linked\n"
      );
    }).pipe(Effect.scoped)
  );

  it.effect("globs and greps with ripgrep in path order", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_search");

      mkdirSync(path.join(kit.dir, "src"), { recursive: true });
      writeFileSync(
        path.join(kit.dir, "src/b.ts"),
        "export const needle = 2;\n"
      );
      writeFileSync(
        path.join(kit.dir, "src/a.ts"),
        "export const needle = 1;\n"
      );
      writeFileSync(path.join(kit.dir, "readme.md"), "no match here\n");

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([
          [GLOB, { pattern: "**/*.ts" }],
          [GREP, { pattern: "needle", glob: "*.ts" }],
        ]),
        textTurn("found"),
      ]);

      const [globbed, grepped] = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "search")
      );

      assert.deepStrictEqual(globbed?.split("\n"), ["src/a.ts", "src/b.ts"]);
      assert.include(grepped, "src/a.ts:1:export const needle = 1;");
      assert.include(grepped, "src/b.ts:1:export const needle = 2;");
      assert.notInclude(grepped, "readme");
    }).pipe(Effect.scoped)
  );

  it.effect("runs bash and reports a failing exit code", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_bash");

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([[BASH, { command: "pwd; echo out; exit 3" }]]),
        textTurn("failed"),
      ]);

      const [text] = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "run")
      );

      assert.include(text, kit.dir);
      assert.include(text, "out");
      assert.include(text, "[exit code 3]");
    }).pipe(Effect.scoped)
  );

  it.effect("adds the Cairn-Thread trailer to commits made through bash", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_trailer");

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([
          [
            BASH,
            {
              command:
                "git init -q && git -c user.name=Scratch -c user.email=scratch@example.invalid commit --allow-empty -q -m 'First commit' && git log -1 --format=%B",
            },
          ],
        ]),
        textTurn("committed"),
      ]);

      const [text] = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "commit")
      );

      assert.include(text, "First commit");
      assert.include(text, "Cairn-Thread: thr_trailer");
    }).pipe(Effect.scoped)
  );

  it.effect("keeps the tail of long bash output", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_long");

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([[BASH, { command: "seq 1 5000" }]]),
        textTurn("long"),
      ]);

      const [text] = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "count")
      );
      const lines = (text ?? "").split("\n");

      assert.include(text, "\n5000");
      assert.isBelow(lines.length, MAX_OUTPUT_LINES + 5);
      assert.notInclude(lines.slice(0, 3), "1");
    }).pipe(Effect.scoped)
  );

  it.effect("keeps the newest line of huge bash output within the limit", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_huge");

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([
          [BASH, { command: "seq 1 400000; echo FINAL-LINE" }],
          [
            BASH,
            {
              command:
                "head -c 300000 /dev/zero | tr '\\0' 'x'; printf 'END-OF-LINE'",
            },
          ],
        ]),
        textTurn("huge"),
      ]);

      const [many, single] = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "flood")
      );

      assert.include(many, "399999\n400000\nFINAL-LINE");
      assert.include(many, "[output truncated:");
      assert.isAtMost(byteLength(many), MAX_OUTPUT_BYTES);
      assert.isAtMost((many ?? "").split("\n").length, MAX_OUTPUT_LINES);

      assert.isTrue((single ?? "").endsWith("xxxxEND-OF-LINE"));
      assert.include(single, "[output truncated:");
      assert.isAtMost(byteLength(single), MAX_OUTPUT_BYTES);
      assert.isAbove(byteLength(single), MAX_OUTPUT_BYTES / 2);
    }).pipe(Effect.scoped)
  );

  it.effect("hides provider and Cairn secrets from bash", () =>
    Effect.gen(function* () {
      yield* withSecretEnvironment;

      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_env");

      yield* open(pi, threadId, kit.dir);
      kit.faux.setResponses([
        toolTurn([[BASH, { command: "env" }]]),
        textTurn("env"),
      ]);

      const [text] = toolResultTexts(
        yield* runTurn(pi, threadId, "req_1", "env")
      );

      for (const name of SECRET_NAMES) {
        assert.notInclude(text, name);
        assert.notInclude(text, "leaked-");
      }

      assert.include(text, "CAIRN_VISIBLE_SETTING=visible-value");
      assert.include(text, "PATH=");
    }).pipe(Effect.scoped)
  );

  it("strips secret variables from a child environment", () => {
    assert.deepStrictEqual(
      sanitizedEnvironment({
        PATH: "/usr/bin",
        ANTHROPIC_BASE_URL: "x",
        CLAUDE_CODE_OAUTH_TOKEN: "x",
        GEMINI_API_KEY: "x",
        GOOGLE_API_KEY: "x",
        OPENROUTER_API_KEY: "x",
        OPENCODE_GO_API_KEY: "x",
        CAIRN_VAULT_KEY: "x",
        CAIRN_DEVICE_SECRET: "x",
        CAIRN_DATA_DIR: "/data",
        HOME: undefined,
      }),
      { PATH: "/usr/bin", CAIRN_DATA_DIR: "/data" }
    );
  });

  it("reserves the truncation note inside the byte limit", () => {
    const wide = "é".repeat(MAX_OUTPUT_BYTES);
    const tail = truncateOutput(wide, "tail");
    const head = truncateOutput(wide, "head");

    for (const text of [tail, head]) {
      assert.isAtMost(byteLength(text), MAX_OUTPUT_BYTES);
      assert.notInclude(text, "\uFFFD");
      assert.include(text, "[output truncated:");
    }

    const lines = Array.from({ length: 3 * MAX_OUTPUT_LINES }, (_, index) =>
      "y".repeat(40 + (index % 7))
    ).join("\n");
    const cut = truncateBytes(
      new TextEncoder().encode(`${lines}\nLAST`),
      "tail",
      9
    );

    assert.isTrue(cut.endsWith("\nLAST"));
    assert.isAtMost(byteLength(cut), MAX_OUTPUT_BYTES);
    assert.isAtMost(cut.split("\n").length, MAX_OUTPUT_LINES);
  });

  it("truncates output by lines from the head or the tail", () => {
    const text = Array.from({ length: MAX_OUTPUT_LINES + 10 }, (_, index) =>
      String(index + 1)
    ).join("\n");
    const head = truncateOutput(text, "head");
    const tail = truncateOutput(text, "tail");

    assert.isTrue(head.startsWith("1\n2\n"));
    assert.isTrue(tail.endsWith(String(MAX_OUTPUT_LINES + 10)));
    assert.notInclude(head, `\n${String(MAX_OUTPUT_LINES + 10)}`);
    assert.strictEqual(truncateOutput("short", "tail"), "short");
  });

  it.effect("kills the child process when the call is aborted", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi, hub } = yield* kit.current;
      const threadId = thread("thr_abort");
      const conversationId = yield* open(pi, threadId, kit.dir);
      const output = yield* hub.subscribe(conversationId);

      kit.faux.setResponses([
        toolTurn([
          [
            BASH,
            { command: "sleep 30 & echo $! > child.pid; echo started; wait" },
          ],
        ]),
        textTurn("stopped"),
      ]);
      yield* pi.submitTurn({
        threadId,
        requestId: request("req_1"),
        kind: "follow_up",
        inputKind: "user",
        text: Option.some("sleep"),
        attachments: [],
      });
      yield* Stream.runHead(output);

      const pid = Number(
        readFileSync(path.join(kit.dir, "child.pid"), "utf-8").trim()
      );

      assert.isTrue(isAlive(pid));

      yield* pi.abortConversation(threadId, true);
      yield* pi.waitForIdle(threadId);

      assert.isFalse(
        yield* settle(
          Effect.sync(() => isAlive(pid)),
          (alive) => !alive
        )
      );
    }).pipe(Effect.scoped)
  );
});
