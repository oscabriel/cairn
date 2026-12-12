import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Option, Result } from "effect";
import { Base64 } from "effect/encoding";

import {
  GHOSTTY_WASM,
  ghosttyExportsOf,
  wasmRuntime,
} from "../src/terminal/TerminalScreens.ts";

type ProbeCall = (...args: ReadonlyArray<number>) => number;

const TERMINAL_DATA = {
  cols: 1,
  rows: 2,
  activeScreen: 6,
  scrollbackRows: 15,
} as const;

const DECODER_OPTION = { maxContinuationBytes: 1, retainContinuation: 2 };

const PROBE_CONTINUATION_BYTES = 64 * 1024;

const runtime = wasmRuntime();

const succeeded = (what: string, result: number) => {
  if (result !== 0) {
    throw new Error(`${what} returned Ghostty result ${String(result)}`);
  }
};

export const ghosttyModule = new runtime.Module(
  readFileSync(fileURLToPath(import.meta.resolve(GHOSTTY_WASM)))
);

export interface DecodedScreen {
  readonly cols: number;
  readonly rows: number;
  readonly alternate: boolean;
  readonly scrollbackRows: number;
  readonly continuation: string;
  text(): string;
  write(data: string): void;
}

export const decodeSnapshot = (snapshot: string): DecodedScreen => {
  const instance = new runtime.Instance(ghosttyModule, {});
  const call = (name: string): ProbeCall =>
    // oxlint-disable-next-line typescript/no-unsafe-return
    Reflect.get(instance.exports, name);
  const exported = Option.getOrThrow(ghosttyExportsOf(runtime, instance));
  const memory = (): ArrayBuffer => exported.memory.buffer;
  const view = () => new DataView(memory());
  const alloc = call("ghostty_wasm_alloc");
  const scratch = alloc(64);
  const copyIn = (bytes: Uint8Array) => {
    const pointer = alloc(bytes.length);

    new Uint8Array(memory(), pointer, bytes.length).set(bytes);

    return pointer;
  };
  const bytes = Result.getOrThrow(Base64.decode(snapshot));
  const source = copyIn(bytes);

  succeeded(
    "ghostty_snapshot_decoder_new_buf",
    call("ghostty_snapshot_decoder_new_buf")(0, scratch, source, bytes.length)
  );

  const decoder = view().getUint32(scratch, true);

  view().setUint8(scratch + 8, 1);
  succeeded(
    "retain continuation",
    call("ghostty_snapshot_decoder_set")(
      decoder,
      DECODER_OPTION.retainContinuation,
      scratch + 8
    )
  );
  view().setUint32(scratch + 12, PROBE_CONTINUATION_BYTES, true);
  succeeded(
    "max continuation",
    call("ghostty_snapshot_decoder_set")(
      decoder,
      DECODER_OPTION.maxContinuationBytes,
      scratch + 12
    )
  );
  succeeded(
    "ghostty_snapshot_decoder_decode",
    call("ghostty_snapshot_decoder_decode")(decoder, scratch + 16)
  );

  const terminal = view().getUint32(scratch + 16, true);
  const read = (key: number) => {
    view().setUint32(scratch + 24, 0, true);
    succeeded(
      "ghostty_terminal_get",
      call("ghostty_terminal_get")(terminal, key, scratch + 24)
    );

    return view().getUint32(scratch + 24, true);
  };
  const allocated = (
    produce: (pointerOut: number, lengthOut: number) => number
  ) => {
    succeeded("allocated output", produce(scratch + 32, scratch + 36));

    const length = view().getUint32(scratch + 36, true);

    return length === 0
      ? ""
      : new TextDecoder().decode(
          new Uint8Array(memory(), view().getUint32(scratch + 32, true), length)
        );
  };

  return {
    cols: read(TERMINAL_DATA.cols),
    rows: read(TERMINAL_DATA.rows),
    alternate: read(TERMINAL_DATA.activeScreen) === 1,
    scrollbackRows: read(TERMINAL_DATA.scrollbackRows),
    continuation: allocated((pointerOut, lengthOut) =>
      call("ghostty_terminal_continuation_alloc")(
        terminal,
        0,
        pointerOut,
        lengthOut
      )
    ),
    text: () => {
      succeeded(
        "ghostty_formatter_terminal_new",
        call("ghostty_formatter_terminal_new")(0, scratch + 40, terminal)
      );

      const formatter = view().getUint32(scratch + 40, true);
      const text = allocated((pointerOut, lengthOut) =>
        call("ghostty_formatter_format_alloc")(
          formatter,
          0,
          pointerOut,
          lengthOut
        )
      );

      call("ghostty_formatter_free")(formatter);

      return text;
    },
    write: (data: string) => {
      const encoded = new TextEncoder().encode(data);

      call("ghostty_terminal_vt_write")(
        terminal,
        copyIn(encoded),
        encoded.length
      );
    },
  };
};
