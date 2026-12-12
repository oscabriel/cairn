import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { Effect } from "effect";

import { makeGhosttyCore } from "../src/features/thread/terminal/ghostty/GhosttyCore.ts";
import type {
  GhosttyCore,
  GhosttyTheme,
} from "../src/features/thread/terminal/ghostty/GhosttyCore.ts";
import { makeGhosttyRuntime } from "../src/features/thread/terminal/ghostty/GhosttyRuntime.ts";
import type {
  GhosttyRuntime,
  GhosttyUnavailable,
} from "../src/features/thread/terminal/ghostty/GhosttyRuntime.ts";

const { resolve } = createRequire(import.meta.url);

export const vtWasm = (): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(resolve("@cairn/terminal/ghostty-vt.wasm")));

export const ptyWasm = (): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    readFileSync(
      path.join(
        import.meta.dirname,
        "../src/features/thread/terminal/ghostty/ghostty-write-pty.wasm"
      )
    )
  );

export const loadRuntime: Effect.Effect<GhosttyRuntime, GhosttyUnavailable> =
  makeGhosttyRuntime(vtWasm(), ptyWasm());

export const PLAIN_THEME: GhosttyTheme = {
  foreground: { r: 255, g: 255, b: 255 },
  background: { r: 0, g: 0, b: 0 },
  cursor: { r: 255, g: 255, b: 255 },
  palette: [],
  selectionBackground: "rgba(0, 0, 0, 0.3)",
};

export const coreOf = (
  runtime: GhosttyRuntime,
  options: {
    readonly cols?: number;
    readonly rows?: number;
    readonly theme?: GhosttyTheme;
    readonly onReply?: (data: string) => void;
  } = {}
): Effect.Effect<GhosttyCore, never, import("effect").Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() =>
      makeGhosttyCore(runtime, {
        cols: options.cols ?? 12,
        rows: options.rows ?? 3,
        cellWidth: 8,
        cellHeight: 16,
        theme: options.theme ?? PLAIN_THEME,
        onReply: options.onReply ?? (() => {}),
      })
    ),
    (core) =>
      Effect.sync(() => {
        core.dispose();
      })
  );

export const rowText = (core: GhosttyCore): ReadonlyArray<string> =>
  core.frame().rowData.map((row) => row.text);

const USIZE = 4;

export const snapshotOf = (
  runtime: GhosttyRuntime,
  cols: number,
  rows: number,
  text: string
): Uint8Array => {
  const slot = runtime.allocOpaque();

  runtime.call("ghostty_terminal_new", 0, slot, cols, rows);

  const terminal = runtime.readPointer(slot);

  runtime.freeOpaque(slot);

  const limit = runtime.alloc(USIZE);

  runtime.view(limit, USIZE).setUint32(0, 64 * 1024, true);
  runtime.call("ghostty_terminal_set", terminal, 32, limit);
  runtime.free(limit, USIZE);

  const input = new TextEncoder().encode(text);
  const data = runtime.alloc(input.length);

  runtime.bytes(data, input.length).set(input);
  runtime.call("ghostty_terminal_vt_write", terminal, data, input.length);
  runtime.free(data, input.length);

  const written = runtime.alloc(USIZE);

  runtime.call("ghostty_snapshot_encode_buf", terminal, 0, 0, written);

  const size = runtime.view(written, USIZE).getUint32(0, true);
  const output = runtime.alloc(size);

  runtime.call("ghostty_snapshot_encode_buf", terminal, output, size, written);

  const encoded = Uint8Array.from(runtime.bytes(output, size));

  runtime.free(output, size);
  runtime.free(written, USIZE);
  runtime.call("ghostty_terminal_free", terminal);

  return encoded;
};

export const keyEvent = (
  key: string,
  code: string,
  mods: {
    readonly ctrl?: boolean;
    readonly shift?: boolean;
    readonly alt?: boolean;
    readonly meta?: boolean;
  } = {}
): KeyboardEvent =>
  new KeyboardEvent("keydown", {
    key,
    code,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    altKey: mods.alt ?? false,
    metaKey: mods.meta ?? false,
  });
