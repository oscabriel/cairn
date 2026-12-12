import { fileURLToPath } from "node:url";

import type { TerminalSize } from "@cairn/terminal/TerminalFrames";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Result,
  Schema,
} from "effect";
import type { Scope } from "effect";
import { Base64 } from "effect/encoding";

export const SCREEN_SCROLLBACK_BYTES = 4 * 1024 * 1024;

export const SCREEN_SCROLLBACK_LINES = 5000;

export const SCREEN_CONTINUATION_BYTES = 64 * 1024;

export const SCREEN_APC_BYTES = 64 * 1024;

export const SCREEN_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;

export const GHOSTTY_WASM = "@cairn/terminal/ghostty-vt.wasm";

export class TerminalScreenWasm extends Context.Reference<string>(
  "cairn/server/terminal/TerminalScreens/TerminalScreenWasm",
  { defaultValue: () => GHOSTTY_WASM }
) {}

export class TerminalScreenMemoryLimit extends Context.Reference<number>(
  "cairn/server/terminal/TerminalScreens/TerminalScreenMemoryLimit",
  { defaultValue: () => SCREEN_MEMORY_LIMIT_BYTES }
) {}

export const TerminalScreenOperation = Schema.Literals([
  "load",
  "open",
  "write",
  "resize",
  "snapshot",
]);

export type TerminalScreenOperation = typeof TerminalScreenOperation.Type;

export const TerminalScreenFault = Schema.Literals([
  "Unavailable",
  "Trapped",
  "Refused",
  "OverMemory",
]);

export type TerminalScreenFault = typeof TerminalScreenFault.Type;

export class TerminalScreenError extends Schema.TaggedError<TerminalScreenError>()(
  "TerminalScreenError",
  {
    message: Schema.String,
    operation: TerminalScreenOperation,
    fault: TerminalScreenFault,
    cause: Schema.Defect(),
  }
) {}

export interface TerminalScreen {
  write(data: string): Result.Result<void, TerminalScreenError>;
  resize(size: TerminalSize): Result.Result<void, TerminalScreenError>;
  snapshot(): Result.Result<string, TerminalScreenError>;
  memoryBytes(): number;
}

declare const wasmModule: unique symbol;

interface WasmModule {
  readonly [wasmModule]: true;
}

interface WasmMemory {
  readonly buffer: ArrayBuffer;
}

type WasmFunction<Args extends ReadonlyArray<number>, Return> = (
  ...args: Args
) => Return;

interface GhosttyExports {
  readonly memory: WasmMemory;
  readonly ghostty_wasm_alloc: WasmFunction<[length: number], number>;
  readonly ghostty_wasm_free: WasmFunction<
    [pointer: number, length: number],
    void
  >;
  readonly ghostty_free: WasmFunction<
    [allocator: number, pointer: number, length: number],
    void
  >;
  readonly ghostty_terminal_new: WasmFunction<
    [allocator: number, terminalOut: number, cols: number, rows: number],
    number
  >;
  readonly ghostty_terminal_free: WasmFunction<[terminal: number], void>;
  readonly ghostty_terminal_set: WasmFunction<
    [terminal: number, option: number, value: number],
    number
  >;
  readonly ghostty_terminal_vt_write: WasmFunction<
    [terminal: number, pointer: number, length: number],
    void
  >;
  readonly ghostty_terminal_resize: WasmFunction<
    [
      terminal: number,
      cols: number,
      rows: number,
      cellWidth: number,
      cellHeight: number,
    ],
    number
  >;
  readonly ghostty_snapshot_encode_alloc: WasmFunction<
    [
      terminal: number,
      allocator: number,
      pointerOut: number,
      lengthOut: number,
    ],
    number
  >;
}

interface WasmInstance {
  readonly exports: Partial<GhosttyExports>;
}

export interface WasmRuntime {
  compile(bytes: Uint8Array): Promise<WasmModule>;
  readonly Module: new (bytes: Uint8Array) => WasmModule;
  readonly Instance: new (
    module: WasmModule,
    imports: Readonly<Record<string, never>>
  ) => WasmInstance;
  readonly Memory: abstract new (...args: ReadonlyArray<never>) => WasmMemory;
}

export const wasmRuntime = (): WasmRuntime =>
  // oxlint-disable-next-line typescript/no-unsafe-return
  Reflect.get(globalThis, "WebAssembly");

const SUCCESS = 0;

const UNSUPPORTED = -8;

const DEFAULT_ALLOCATOR = 0;

const TERMINAL_OPTION = {
  kittyImageStorageLimit: 16,
  apcMaxBytes: 20,
  apcMaxBytesKitty: 21,
  scrollbackMaxBytes: 28,
  scrollbackMaxLines: 29,
  continuationMaxBytes: 32,
} as const;

const SCRATCH_BYTES = 16;

const UTF8_BYTES_PER_UNIT = 3;

const isFunction = <F>(candidate: F | undefined): candidate is F =>
  typeof candidate === "function";

export const ghosttyExportsOf = (
  runtime: WasmRuntime,
  instance: WasmInstance
): Option.Option<GhosttyExports> => {
  const {
    memory,
    ghostty_wasm_alloc,
    ghostty_wasm_free,
    ghostty_free,
    ghostty_terminal_new,
    ghostty_terminal_free,
    ghostty_terminal_set,
    ghostty_terminal_vt_write,
    ghostty_terminal_resize,
    ghostty_snapshot_encode_alloc,
  } = instance.exports;

  return memory instanceof runtime.Memory &&
    isFunction(ghostty_wasm_alloc) &&
    isFunction(ghostty_wasm_free) &&
    isFunction(ghostty_free) &&
    isFunction(ghostty_terminal_new) &&
    isFunction(ghostty_terminal_free) &&
    isFunction(ghostty_terminal_set) &&
    isFunction(ghostty_terminal_vt_write) &&
    isFunction(ghostty_terminal_resize) &&
    isFunction(ghostty_snapshot_encode_alloc)
    ? Option.some({
        memory,
        ghostty_wasm_alloc,
        ghostty_wasm_free,
        ghostty_free,
        ghostty_terminal_new,
        ghostty_terminal_free,
        ghostty_terminal_set,
        ghostty_terminal_vt_write,
        ghostty_terminal_resize,
        ghostty_snapshot_encode_alloc,
      })
    : Option.none();
};

const faultOf = (
  operation: TerminalScreenOperation,
  fault: TerminalScreenFault,
  message: string,
  cause: unknown
) => new TerminalScreenError({ message, operation, fault, cause });

const trapped = (operation: TerminalScreenOperation) => (cause: unknown) =>
  faultOf(
    operation,
    "Trapped",
    `The terminal screen trapped during ${operation}; the brain keeps the terminal on its raw scrollback from here.`,
    cause
  );

const refused = (operation: TerminalScreenOperation, result: number) =>
  faultOf(
    operation,
    "Refused",
    `The terminal screen refused ${operation} with Ghostty result ${String(result)}.`,
    result
  );

const openScreen = (
  runtime: WasmRuntime,
  module: WasmModule,
  size: TerminalSize,
  memoryLimit: number
): Result.Result<
  { readonly screen: TerminalScreen; readonly free: () => void },
  TerminalScreenError
> =>
  Result.flatMap(
    Result.try({
      try: () => new runtime.Instance(module, {}),
      catch: trapped("open"),
    }),
    (instance) =>
      Result.flatMap(
        Result.fromOption(ghosttyExportsOf(runtime, instance), () =>
          faultOf(
            "open",
            "Unavailable",
            "The terminal screen's WebAssembly module lacks a function the brain calls; it is not libghostty-vt 1.1.",
            instance
          )
        ),
        (ghostty) =>
          Result.try({
            try: () => bindScreen(ghostty, size, memoryLimit),
            catch: trapped("open"),
          }).pipe(Result.flatMap((bound) => bound))
      )
  );

const bindScreen = (
  ghostty: GhosttyExports,
  size: TerminalSize,
  memoryLimit: number
): Result.Result<
  { readonly screen: TerminalScreen; readonly free: () => void },
  TerminalScreenError
> => {
  const view = () => new DataView(ghostty.memory.buffer);
  const scratch = ghostty.ghostty_wasm_alloc(SCRATCH_BYTES);

  view().setUint32(scratch, 0, true);

  const created = ghostty.ghostty_terminal_new(
    DEFAULT_ALLOCATOR,
    scratch,
    size.cols,
    size.rows
  );

  if (created !== SUCCESS) {
    return Result.fail(refused("open", created));
  }

  const terminal = view().getUint32(scratch, true);
  const setLimit = (option: number, value: number) => {
    view().setUint32(scratch, value, true);

    return ghostty.ghostty_terminal_set(terminal, option, scratch);
  };
  const limits = [
    [TERMINAL_OPTION.continuationMaxBytes, SCREEN_CONTINUATION_BYTES],
    [TERMINAL_OPTION.scrollbackMaxBytes, SCREEN_SCROLLBACK_BYTES],
    [TERMINAL_OPTION.scrollbackMaxLines, SCREEN_SCROLLBACK_LINES],
    [TERMINAL_OPTION.apcMaxBytes, SCREEN_APC_BYTES],
    [TERMINAL_OPTION.apcMaxBytesKitty, SCREEN_APC_BYTES],
  ] as const;
  const unset = limits
    .map(([option, value]) => setLimit(option, value))
    .find((result) => result !== SUCCESS);

  view().setBigUint64(scratch, 0n, true);

  const images = ghostty.ghostty_terminal_set(
    terminal,
    TERMINAL_OPTION.kittyImageStorageLimit,
    scratch
  );

  if (unset !== undefined || (images !== SUCCESS && images !== UNSUPPORTED)) {
    ghostty.ghostty_terminal_free(terminal);

    return Result.fail(refused("open", unset ?? images));
  }

  const encoder = new TextEncoder();
  let input = { pointer: 0, capacity: 0 };
  let freed = false;

  const capacityFor = (units: number) => {
    const needed = units * UTF8_BYTES_PER_UNIT;

    if (needed > input.capacity) {
      if (input.capacity > 0) {
        ghostty.ghostty_wasm_free(input.pointer, input.capacity);
      }

      input = { pointer: ghostty.ghostty_wasm_alloc(needed), capacity: needed };
    }

    return input;
  };

  const withinMemory = (
    operation: TerminalScreenOperation
  ): Result.Result<void, TerminalScreenError> =>
    ghostty.memory.buffer.byteLength > memoryLimit
      ? Result.fail(
          faultOf(
            operation,
            "OverMemory",
            `The terminal screen grew past ${String(memoryLimit)} bytes; the brain keeps the terminal on its raw scrollback from here.`,
            ghostty.memory.buffer.byteLength
          )
        )
      : Result.void;

  const write = (data: string) =>
    Result.flatMap(
      Result.try({
        try: () => {
          const target = capacityFor(data.length);
          const { written } = encoder.encodeInto(
            data,
            new Uint8Array(
              ghostty.memory.buffer,
              target.pointer,
              target.capacity
            )
          );

          ghostty.ghostty_terminal_vt_write(terminal, target.pointer, written);
        },
        catch: trapped("write"),
      }),
      () => withinMemory("write")
    );

  const resize = (next: TerminalSize) =>
    Result.flatMap(
      Result.try({
        try: () =>
          ghostty.ghostty_terminal_resize(terminal, next.cols, next.rows, 0, 0),
        catch: trapped("resize"),
      }),
      (result) =>
        result === SUCCESS
          ? withinMemory("resize")
          : Result.fail(refused("resize", result))
    );

  const snapshot = () =>
    Result.flatMap(
      Result.try({
        try: () => {
          const result = ghostty.ghostty_snapshot_encode_alloc(
            terminal,
            DEFAULT_ALLOCATOR,
            scratch,
            scratch + 4
          );

          if (result !== SUCCESS) {
            return Result.fail(refused("snapshot", result));
          }

          const pointer = view().getUint32(scratch, true);
          const length = view().getUint32(scratch + 4, true);
          const encoded = Base64.encode(
            new Uint8Array(ghostty.memory.buffer, pointer, length)
          );

          ghostty.ghostty_free(DEFAULT_ALLOCATOR, pointer, length);

          return Result.succeed(encoded);
        },
        catch: trapped("snapshot"),
      }),
      (encoded) =>
        Result.flatMap(encoded, (text) =>
          Result.map(withinMemory("snapshot"), () => text)
        )
    );

  const free = () => {
    if (freed) {
      return;
    }

    freed = true;
    Result.try(() => {
      ghostty.ghostty_terminal_free(terminal);
    });
  };

  return Result.succeed({
    screen: {
      write,
      resize,
      snapshot,
      memoryBytes: () => ghostty.memory.buffer.byteLength,
    },
    free,
  });
};

export class TerminalScreens extends Context.Service<
  TerminalScreens,
  {
    open(
      size: TerminalSize
    ): Effect.Effect<TerminalScreen, TerminalScreenError, Scope.Scope>;
  }
>()("cairn/server/terminal/TerminalScreens") {
  static readonly layerNoDeps = Layer.effect(
    TerminalScreens,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const location = yield* TerminalScreenWasm;
      const memoryLimit = yield* TerminalScreenMemoryLimit;
      const runtime = wasmRuntime();
      const unavailable = (cause: unknown) =>
        faultOf(
          "load",
          "Unavailable",
          `Loading the terminal screen's WebAssembly (${location}) failed, so terminals reattach with raw scrollback only. Check that @cairn/terminal ships ghostty-vt.wasm, then restart the brain.`,
          cause
        );
      const module = yield* Effect.cached(
        Effect.gen(function* () {
          const file = yield* Effect.try({
            try: () => fileURLToPath(import.meta.resolve(location)),
            catch: unavailable,
          });
          const bytes = yield* fs
            .readFile(file)
            .pipe(Effect.mapError(unavailable));

          return yield* Effect.tryPromise({
            try: async () => await runtime.compile(bytes),
            catch: unavailable,
          });
        })
      );

      const open = Effect.fn("TerminalScreens.open")(function* (
        size: TerminalSize
      ) {
        const compiled = yield* module;
        const opened = openScreen(runtime, compiled, size, memoryLimit);

        if (Result.isFailure(opened)) {
          return yield* opened.failure;
        }

        const { screen, free } = opened.success;

        yield* Effect.addFinalizer(() => Effect.sync(free));

        return screen;
      });

      return TerminalScreens.of({ open });
    })
  );

  static readonly layer = this.layerNoDeps;
}
