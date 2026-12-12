import { writeFileSync } from "node:fs";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Result } from "effect";

import {
  SCREEN_SCROLLBACK_LINES,
  TerminalScreenMemoryLimit,
  TerminalScreens,
  TerminalScreenWasm,
} from "../src/terminal/TerminalScreens.ts";
import type { TerminalScreen } from "../src/terminal/TerminalScreens.ts";
import { decodeSnapshot } from "./GhosttyProbe.ts";
import { tempDir } from "./TestKit.ts";

const EMPTY_WASM_MODULE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);

const screensWith = (
  settings: { readonly wasm?: string; readonly memoryLimit?: number } = {}
) =>
  Effect.map(
    Layer.build(
      TerminalScreens.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            ...(settings.wasm === undefined
              ? []
              : [Layer.succeed(TerminalScreenWasm, settings.wasm)]),
            ...(settings.memoryLimit === undefined
              ? []
              : [
                  Layer.succeed(
                    TerminalScreenMemoryLimit,
                    settings.memoryLimit
                  ),
                ])
          )
        )
      )
    ),
    (context) => Context.get(context, TerminalScreens)
  );

const written = (screen: TerminalScreen, data: string) => {
  expect(Result.isSuccess(screen.write(data))).toBeTruthy();
};

const snapshotOf = (screen: TerminalScreen) =>
  Result.getOrThrow(screen.snapshot());

const numberedLines = (from: number, count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      `\u001B[32m${String(from + index).padStart(6)}\u001B[0m the quick brown fox\r\n`
  ).join("");

const faultOf = (screens: TerminalScreens["Service"]) =>
  screens.open({ cols: 40, rows: 5 }).pipe(
    Effect.flip,
    Effect.map((failure) => `${failure.operation}:${failure.fault}`)
  );

describe("terminal screens", () => {
  it.effect("snapshots the scrollback, the grid and the cursor's line", () =>
    Effect.gen(function* () {
      const screens = yield* screensWith();
      const screen = yield* screens.open({ cols: 40, rows: 5 });

      written(screen, numberedLines(1, 20));
      written(screen, "$ ready");

      const decoded = decodeSnapshot(snapshotOf(screen));

      expect({
        cols: decoded.cols,
        rows: decoded.rows,
        alternate: decoded.alternate,
        scrollbackRows: decoded.scrollbackRows,
        first: decoded.text().split("\n")[0]?.trim(),
        last: decoded.text().split("\n").at(-1),
      }).toStrictEqual({
        cols: 40,
        rows: 5,
        alternate: false,
        scrollbackRows: 16,
        first: "1 the quick brown fox",
        last: "$ ready",
      });
    }).pipe(Effect.scoped)
  );

  it.effect(
    "snapshots the alternate screen over the primary one, and the primary comes back when a viewer leaves it",
    () =>
      Effect.gen(function* () {
        const screens = yield* screensWith();
        const screen = yield* screens.open({ cols: 40, rows: 5 });

        written(screen, "shell history\r\n$ vim\r\n");
        written(screen, "\u001B[?1049h\u001B[2J\u001B[Hediting a file");

        const decoded = decodeSnapshot(snapshotOf(screen));
        const onAlternate = decoded.text();

        decoded.write("\u001B[?1049l");

        expect({
          alternate: decoded.alternate,
          onAlternate: onAlternate.trim(),
          afterLeaving: decoded.text().trim(),
        }).toStrictEqual({
          alternate: true,
          onAlternate: "editing a file",
          afterLeaving: "shell history\n$ vim",
        });
      }).pipe(Effect.scoped)
  );

  it.effect(
    "carries a sequence the shell left unfinished, so the viewer finishes it instead of printing it",
    () =>
      Effect.gen(function* () {
        const screens = yield* screensWith();
        const screen = yield* screens.open({ cols: 40, rows: 5 });

        written(screen, "plain \u001B[3");

        const csi = decodeSnapshot(snapshotOf(screen));

        csi.write("1mred\u001B[0m");
        written(screen, "1m\u001B]0;a long ti");

        const osc = decodeSnapshot(snapshotOf(screen));

        osc.write("tle\u0007after");

        expect({
          continuation: csi.continuation,
          finished: csi.text(),
          oscContinuation: osc.continuation,
          oscFinished: osc.text(),
        }).toStrictEqual({
          continuation: "\u001B[3",
          finished: "plain red",
          oscContinuation: "\u001B]0;a long ti",
          oscFinished: "plain after",
        });
      }).pipe(Effect.scoped)
  );

  it.effect(
    "keeps its scrollback within the line limit however much the shell prints",
    () =>
      Effect.gen(function* () {
        const screens = yield* screensWith();
        const screen = yield* screens.open({ cols: 120, rows: 30 });

        for (let from = 0; from < 60_000; from += 1000) {
          written(screen, numberedLines(from, 1000));
        }

        const decoded = decodeSnapshot(snapshotOf(screen));
        const lines = decoded.text().split("\n");

        expect({
          withinLimit: decoded.scrollbackRows <= SCREEN_SCROLLBACK_LINES,
          kept: decoded.scrollbackRows > 0,
          newest: lines.at(-1)?.trim(),
        }).toStrictEqual({
          withinLimit: true,
          kept: true,
          newest: "59999 the quick brown fox",
        });
      }).pipe(Effect.scoped)
  );

  it.effect("resizes its grid, and a snapshot carries the new size", () =>
    Effect.gen(function* () {
      const screens = yield* screensWith();
      const screen = yield* screens.open({ cols: 120, rows: 30 });

      written(screen, "before\r\n");
      expect(
        Result.isSuccess(screen.resize({ cols: 80, rows: 24 }))
      ).toBeTruthy();

      const decoded = decodeSnapshot(snapshotOf(screen));

      expect({
        cols: decoded.cols,
        rows: decoded.rows,
        text: decoded.text().trim(),
      }).toStrictEqual({ cols: 80, rows: 24, text: "before" });
    }).pipe(Effect.scoped)
  );

  it.effect(
    "fails a write past its memory limit, and another screen stays whole",
    () =>
      Effect.gen(function* () {
        const screens = yield* screensWith({ memoryLimit: 3 * 1024 * 1024 });
        const flooded = yield* screens.open({ cols: 120, rows: 30 });
        const quiet = yield* screens.open({ cols: 40, rows: 5 });
        const faults: Array<string> = [];

        for (let from = 0; from < 30_000 && faults.length === 0; from += 1000) {
          const result = flooded.write(numberedLines(from, 1000));

          if (Result.isFailure(result)) {
            faults.push(`${result.failure.operation}:${result.failure.fault}`);
          }
        }

        written(quiet, "still here");

        expect({
          faults,
          quiet: decodeSnapshot(snapshotOf(quiet)).text(),
        }).toStrictEqual({ faults: ["write:OverMemory"], quiet: "still here" });
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses to open when the WebAssembly is missing or is not libghostty-vt",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-terminal-screens-");
        const empty = path.join(dir, "empty.wasm");

        writeFileSync(empty, EMPTY_WASM_MODULE);

        const missing = yield* screensWith({
          wasm: path.join(dir, "absent.wasm"),
        });
        const foreign = yield* screensWith({ wasm: empty });
        expect({
          missing: yield* faultOf(missing),
          foreign: yield* faultOf(foreign),
        }).toStrictEqual({
          missing: "load:Unavailable",
          foreign: "open:Unavailable",
        });
      }).pipe(Effect.scoped)
  );
});
