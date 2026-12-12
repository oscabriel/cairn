import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { CELL_WIDE } from "../src/features/thread/terminal/ghostty/GhosttyCore.ts";
import { KEYBOARD_CODES } from "../src/features/thread/terminal/ghostty/GhosttyKeys.ts";
import {
  coreOf,
  keyEvent,
  loadRuntime,
  rowText,
  snapshotOf,
} from "./GhosttyKit.ts";

const PLAIN_KEYS = { apple: false, layout: Option.none() } as const;

describe("the Ghostty core on the real libghostty-vt", () => {
  it.effect("draws written text", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime);

      core.write("hi\r\nthere", Option.none());

      assert.deepStrictEqual(rowText(core), ["hi", "there", ""]);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "keeps a column for each half of wide text, marking the spacer",
    () =>
      Effect.gen(function* () {
        const runtime = yield* loadRuntime;
        const core = yield* coreOf(runtime);

        core.write("日本x", Option.none());

        const [row] = core.frame().rowData;

        assert.deepStrictEqual(
          {
            text: row?.text,
            wide: row?.cells.slice(0, 5).map((cell) => cell.wide),
          },
          {
            text: "日 本 x",
            wide: [
              CELL_WIDE.narrow,
              CELL_WIDE.spacerTail,
              CELL_WIDE.narrow,
              CELL_WIDE.spacerTail,
              CELL_WIDE.narrow,
            ],
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "answers the shell's queries live, and stays silent while it replays",
    () =>
      Effect.gen(function* () {
        const runtime = yield* loadRuntime;
        const replies: Array<string> = [];
        const core = yield* coreOf(runtime, {
          onReply: (data) => {
            replies.push(data);
          },
        });

        core.resetAndWrite("old\u001B[c");

        const replayed = replies.length;

        core.write("\u001B[c", Option.none());

        assert.deepStrictEqual(
          {
            replayed,
            answered:
              replies.length === 1 && replies[0]?.startsWith("\u001B[?"),
            screen: rowText(core)[0],
          },
          { replayed: 0, answered: true, screen: "old" }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "restores a brain snapshot in place, silently, and refuses a broken one",
    () =>
      Effect.gen(function* () {
        const runtime = yield* loadRuntime;
        const replies: Array<string> = [];
        const core = yield* coreOf(runtime, {
          onReply: (data) => {
            replies.push(data);
          },
        });
        const snapshot = snapshotOf(runtime, 12, 3, "restored\r\n$ ls");

        core.write("before", Option.none());

        const restored = core.restore(snapshot);
        const afterRestore = rowText(core);
        const broken = core.restore(new Uint8Array([1, 2, 3]));

        core.write("\u001B[c", Option.none());

        assert.deepStrictEqual(
          {
            restored,
            afterRestore,
            broken,
            afterBroken: rowText(core),
            replies: replies.length,
          },
          {
            restored: true,
            afterRestore: ["restored", "$ ls", ""],
            broken: false,
            afterBroken: ["restored", "$ ls", ""],
            replies: 1,
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect("continues a control sequence split across attachment", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime);
      const snapshot = snapshotOf(runtime, 12, 3, "a\u001B[3");

      assert.isTrue(core.restore(snapshot));
      core.write("1mb", Option.none());

      assert.deepStrictEqual(rowText(core), ["ab", "", ""]);
    }).pipe(Effect.scoped)
  );

  it.effect("selects a word, a line and everything, unwrapping text", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime, { cols: 12, rows: 3 });

      core.write("hello world\r\nnext", Option.none());

      const word = Option.isSome(core.selectWord(1, 0))
        ? core.selectionText(true)
        : "";
      const line = Option.isSome(core.selectLine(0, 1))
        ? core.selectionText(true)
        : "";

      core.selectAll();

      const all = core.selectionText(true);

      core.clearSelection();

      assert.deepStrictEqual(
        { word, line, all, cleared: core.selectionText(true) },
        { word: "hello", line: "next", all: "hello world\nnext", cleared: "" }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("scrolls through history and back to the live screen", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime, { cols: 12, rows: 3 });

      core.write(
        Array.from({ length: 10 }, (_, at) => `line ${String(at)}`).join(
          "\r\n"
        ),
        Option.none()
      );

      const live = core.isViewportActive();

      core.scroll(-2);

      const scrolled = {
        active: core.isViewportActive(),
        top: rowText(core)[0],
        offset: Option.map(core.scrollbar(), (bar) => bar.offset),
      };

      core.scrollToBottom();

      assert.deepStrictEqual(
        { live, scrolled, back: core.isViewportActive() },
        {
          live: true,
          scrolled: { active: false, top: "line 5", offset: Option.some(5) },
          back: true,
        }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("encodes keys as the screen's modes ask", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime);
      const press = (event: KeyboardEvent) =>
        core.encodeKey(event, "press", PLAIN_KEYS);
      const before = [
        press(keyEvent("a", "KeyA")),
        press(keyEvent("Enter", "Enter")),
        press(keyEvent("c", "KeyC", { ctrl: true })),
        press(keyEvent("ArrowUp", "ArrowUp")),
        press(keyEvent("b", "KeyB", { alt: true })),
      ];

      core.write("\u001B[?1h", Option.none());

      assert.deepStrictEqual(
        { before, cursorKeys: press(keyEvent("ArrowUp", "ArrowUp")) },
        {
          before: ["a", "\r", "\u0003", "\u001B[A", "\u001Bb"],
          cursorKeys: "\u001BOA",
        }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("brackets a paste and reports focus only when the shell asks", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime);
      const plain = {
        paste: core.encodePaste("ls\n"),
        focus: core.encodeFocus(true),
      };

      core.write("\u001B[?2004h\u001B[?1004h", Option.none());

      assert.deepStrictEqual(
        {
          plain,
          asked: {
            paste: core.encodePaste("ls\n"),
            focus: core.encodeFocus(true),
            blur: core.encodeFocus(false),
          },
        },
        {
          plain: { paste: "ls\r", focus: "" },
          asked: {
            paste: "\u001B[200~ls\n\u001B[201~",
            focus: "\u001B[I",
            blur: "\u001B[O",
          },
        }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("reports mouse presses in SGR once the shell tracks them", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime);
      const pressAt = (x: number, y: number) =>
        core.encodeMouse({
          action: "press",
          button: Option.some(1),
          mods: 0,
          x,
          y,
          screenWidth: 12 * 8 + 8,
          screenHeight: 3 * 16 + 8,
          cellWidth: 8,
          cellHeight: 16,
          paddingLeft: 4,
          paddingRight: 4,
          paddingTop: 4,
          paddingBottom: 4,
          anyButtonPressed: true,
        });
      const untracked = core.isMouseTracking();

      core.write("\u001B[?1000h\u001B[?1006h", Option.none());

      assert.deepStrictEqual(
        {
          untracked,
          tracked: core.isMouseTracking(),
          report: pressAt(4 + 8 * 2 + 1, 4 + 16 + 1),
        },
        {
          untracked: false,
          tracked: true,
          report: { data: "\u001B[<0;3;2M", binary: false },
        }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("finds an OSC 8 link under a cell", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime);

      core.write(
        "\u001B]8;;https://example.com/a\u001B\\link\u001B]8;;\u001B\\ x",
        Option.none()
      );

      assert.deepStrictEqual(
        [
          core.hyperlinkAt(0, 0),
          core.hyperlinkAt(3, 0),
          core.hyperlinkAt(5, 0),
        ],
        [
          Option.some("https://example.com/a"),
          Option.some("https://example.com/a"),
          Option.none(),
        ]
      );
    }).pipe(Effect.scoped)
  );

  it.effect(
    "holds synchronized output until the shell or the surface ends it",
    () =>
      Effect.gen(function* () {
        const runtime = yield* loadRuntime;
        const core = yield* coreOf(runtime);
        let ended = 0;
        const countEnd = (): void => {
          ended += 1;
        };
        const onEnd = Option.some(countEnd);

        core.write("\u001B[?2026h", Option.none());

        const held = core.isSynchronizedOutput();

        core.write("frame\u001B[?2026l", onEnd);

        const released = core.isSynchronizedOutput();

        core.write("\u001B[?2026h", Option.none());
        core.endSynchronizedOutput();

        assert.deepStrictEqual(
          { held, released, ended, forced: core.isSynchronizedOutput() },
          { held: true, released: false, ended: 1, forced: false }
        );
      }).pipe(Effect.scoped)
  );
});

const enumNameOf = (code: string): string =>
  code
    .replace(/^Key(?<letter>[A-Z])$/u, "$<letter>")
    .replace(/^NumpadArrow/u, "Numpad")
    .replaceAll(/(?<before>[a-z])(?<after>[A-Z0-9])/gu, "$<before>_$<after>")
    .toUpperCase();

describe("the key table", () => {
  it.effect("lines every browser key code up with libghostty-vt's keys", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const values = runtime.layout("GhosttyKey").values ?? {};
      const misplaced = KEYBOARD_CODES.flatMap((code, index) => {
        const value = values[enumNameOf(code)];

        return value === index ? [] : [`${code}:${String(value)}`];
      });

      assert.deepStrictEqual(misplaced, []);
    })
  );
});
