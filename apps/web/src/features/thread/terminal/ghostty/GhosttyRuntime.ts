import vtUrl from "@cairn/terminal/ghostty-vt.wasm?url";
import { Effect, Option, Predicate, Schema, Semaphore } from "effect";

import ptyUrl from "./ghostty-write-pty.wasm?url&no-inline";

type WasmFunction = (...args: ReadonlyArray<number | bigint>) => number;

const TypeField = Schema.Struct({
  offset: Schema.Int,
  size: Schema.Int,
  type: Schema.String,
});

const TypeLayout = Schema.Struct({
  kind: Schema.String,
  size: Schema.Int,
  fields: Schema.optionalKey(Schema.Record(Schema.String, TypeField)),
  values: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
});

export type GhosttyTypeLayout = typeof TypeLayout.Type;

const TypeSchema = Schema.Struct({
  library_version: Schema.String,
  types: Schema.Record(Schema.String, TypeLayout),
});

const decodeTypeSchema = Schema.decodeUnknownSync(
  Schema.fromJsonString(TypeSchema)
);

export class GhosttyUnavailable extends Schema.TaggedError<GhosttyUnavailable>()(
  "GhosttyUnavailable",
  {
    reason: Schema.Literals(["fetch", "instantiate", "abi", "canvas"]),
    cause: Schema.Defect(),
  }
) {
  override get message(): string {
    return `GhosttyRuntime: the terminal could not start (${this.reason}). Reload the page to try again.`;
  }
}

export interface GhosttyRuntime {
  readonly version: string;
  call(name: string, ...args: ReadonlyArray<number | bigint>): number;
  fn(name: string): WasmFunction;
  layout(name: string): GhosttyTypeLayout;
  field(
    structName: string,
    fieldName: string
  ): { readonly offset: number; readonly size: number };
  enumValue(enumName: string, key: string): number;
  alloc(size: number): number;
  free(pointer: number, size: number): void;
  allocOpaque(): number;
  freeOpaque(pointer: number): void;
  readPointer(slot: number): number;
  attachPtyWriter(terminal: number, writer: (data: string) => void): number;
  detachPtyWriter(terminal: number, id: number): void;
  view(pointer: number, size: number): DataView;
  bytes(pointer: number, size: number): Uint8Array;
  memoryView(): DataView;
  memoryBytes(): Uint8Array;
  setField(
    pointer: number,
    structName: string,
    fieldName: string,
    value: number
  ): void;
  readField(pointer: number, structName: string, fieldName: string): number;
}

const textDecoder = new TextDecoder();

const missing = (what: string): never => {
  throw new Error(`GhosttyRuntime: libghostty-vt has no ${what}`);
};

const exportedFunction = (
  exports: WebAssembly.Exports,
  name: string
): WasmFunction => {
  const exported = exports[name];

  return Predicate.isFunction(exported)
    ? // eslint-disable-next-line typescript/no-unsafe-type-assertion
      (exported as WasmFunction)
    : missing(`export ${name}`);
};

const exportedMemory = (exports: WebAssembly.Exports): WebAssembly.Memory => {
  const { memory } = exports;

  return memory instanceof WebAssembly.Memory
    ? memory
    : missing("exported memory");
};

const nulTerminated = (memory: WebAssembly.Memory, pointer: number): string => {
  const bytes = new Uint8Array(memory.buffer);
  const end = bytes.indexOf(0, pointer);

  return textDecoder.decode(
    bytes.subarray(pointer, end === -1 ? bytes.length : end)
  );
};

const scalarTypes = new Set(["bool", "u8", "u16", "i32", "u32", "u64", "f32"]);

const writeScalar = (
  view: DataView,
  offset: number,
  type: string,
  value: number
): void => {
  if (type === "bool" || type === "u8") {
    view.setUint8(offset, value);
  } else if (type === "u16") {
    view.setUint16(offset, value, true);
  } else if (type === "i32") {
    view.setInt32(offset, value, true);
  } else if (type === "u32") {
    view.setUint32(offset, value, true);
  } else if (type === "u64") {
    view.setBigUint64(offset, BigInt(value), true);
  } else if (type === "f32") {
    view.setFloat32(offset, value, true);
  } else {
    missing(`scalar type ${type}`);
  }
};

const readScalar = (view: DataView, offset: number, type: string): number => {
  if (type === "bool" || type === "u8") {
    return view.getUint8(offset);
  }

  if (type === "u16") {
    return view.getUint16(offset, true);
  }

  if (type === "i32") {
    return view.getInt32(offset, true);
  }

  if (type === "u32") {
    return view.getUint32(offset, true);
  }

  if (type === "u64") {
    return Number(view.getBigUint64(offset, true));
  }

  return type === "f32"
    ? view.getFloat32(offset, true)
    : missing(`scalar type ${type}`);
};

const SCALAR_BY_SIZE: ReadonlyMap<number, string> = new Map([
  [4, "u32"],
  [2, "u16"],
]);

const TERMINAL_OPTION = "GhosttyTerminalOption";

const runtimeOf = (
  instance: WebAssembly.Instance,
  installTrampoline: (
    runtime: Omit<GhosttyRuntime, "attachPtyWriter" | "detachPtyWriter">,
    writers: Map<number, (data: string) => void>
  ) => number
): GhosttyRuntime => {
  const { exports } = instance;
  const memory = exportedMemory(exports);
  const functions = new Map<string, WasmFunction>();
  let dataView = new DataView(memory.buffer);
  let byteView = new Uint8Array(memory.buffer);

  const fn = (name: string): WasmFunction => {
    const cached = functions.get(name);

    if (cached !== undefined) {
      return cached;
    }

    const found = exportedFunction(exports, name);

    functions.set(name, found);

    return found;
  };

  const call = (name: string, ...args: ReadonlyArray<number | bigint>) =>
    fn(name)(...args);

  const schema = decodeTypeSchema(
    nulTerminated(memory, call("ghostty_type_json"))
  );

  const layout = (name: string): GhosttyTypeLayout =>
    schema.types[name] ?? missing(`type ${name}`);

  const field = (structName: string, fieldName: string) =>
    layout(structName).fields?.[fieldName] ??
    missing(`field ${structName}.${fieldName}`);

  const enumValue = (enumName: string, key: string): number =>
    layout(enumName).values?.[key] ?? missing(`value ${enumName}.${key}`);

  const refresh = (): void => {
    if (byteView.byteLength === 0) {
      dataView = new DataView(memory.buffer);
      byteView = new Uint8Array(memory.buffer);
    }
  };

  const memoryView = (): DataView => {
    refresh();

    return dataView;
  };

  const memoryBytes = (): Uint8Array => {
    refresh();

    return byteView;
  };

  const scalarTypeOf = (type: string): string => {
    const named = schema.types[type];

    if (named === undefined) {
      return type;
    }

    if (named.kind === "enum") {
      return "u32";
    }

    if (named.kind !== "alias" && named.kind !== "packed") {
      return type;
    }

    return SCALAR_BY_SIZE.get(named.size) ?? "u8";
  };

  const scalarOf = (structName: string, fieldName: string) => {
    const found = field(structName, fieldName);
    const type = scalarTypeOf(found.type);

    return scalarTypes.has(type)
      ? { offset: found.offset, type }
      : missing(`scalar field ${structName}.${fieldName}`);
  };

  const base = {
    version: schema.library_version,
    call,
    fn,
    layout,
    field,
    enumValue,
    alloc: (size: number): number => {
      const pointer = call("ghostty_wasm_alloc", size);

      if (pointer === 0) {
        return missing(`room for ${String(size)} bytes`);
      }

      memoryBytes().fill(0, pointer, pointer + size);

      return pointer;
    },
    free: (pointer: number, size: number): void => {
      if (pointer !== 0) {
        call("ghostty_wasm_free", pointer, size);
      }
    },
    allocOpaque: (): number => {
      const pointer = call("ghostty_wasm_alloc_opaque");

      if (pointer === 0) {
        return missing("room for an opaque pointer");
      }

      memoryView().setUint32(pointer, 0, true);

      return pointer;
    },
    freeOpaque: (pointer: number): void => {
      if (pointer !== 0) {
        call("ghostty_wasm_free_opaque", pointer);
      }
    },
    readPointer: (slot: number): number => memoryView().getUint32(slot, true),
    view: (pointer: number, size: number): DataView =>
      new DataView(memoryView().buffer, pointer, size),
    bytes: (pointer: number, size: number): Uint8Array =>
      new Uint8Array(memoryView().buffer, pointer, size),
    memoryView,
    memoryBytes,
    setField: (
      pointer: number,
      structName: string,
      fieldName: string,
      value: number
    ): void => {
      const { offset, type } = scalarOf(structName, fieldName);

      writeScalar(memoryView(), pointer + offset, type, value);
    },
    readField: (
      pointer: number,
      structName: string,
      fieldName: string
    ): number => {
      const { offset, type } = scalarOf(structName, fieldName);

      return readScalar(memoryView(), pointer + offset, type);
    },
  };

  const writers = new Map<number, (data: string) => void>();
  const writePty = installTrampoline(base, writers);
  const userdataOption = enumValue(TERMINAL_OPTION, "USERDATA");
  const writePtyOption = enumValue(TERMINAL_OPTION, "WRITE_PTY");
  let nextWriter = 1;

  return {
    ...base,
    attachPtyWriter: (terminal, writer) => {
      const id = nextWriter;

      nextWriter += 1;
      writers.set(id, writer);
      call("ghostty_terminal_set", terminal, userdataOption, id);
      call("ghostty_terminal_set", terminal, writePtyOption, writePty);

      return id;
    },
    detachPtyWriter: (terminal, id) => {
      call("ghostty_terminal_set", terminal, writePtyOption, 0);
      call("ghostty_terminal_set", terminal, userdataOption, 0);
      writers.delete(id);
    },
  };
};

const instantiate = (bytes: BufferSource, imports: WebAssembly.Imports) =>
  Effect.tryPromise({
    try: async () => {
      const source = await WebAssembly.instantiate(bytes, imports);

      return source.instance;
    },
    catch: (cause) => new GhosttyUnavailable({ reason: "instantiate", cause }),
  });

export const makeGhosttyRuntime = Effect.fnUntraced(function* (
  vt: BufferSource,
  pty: BufferSource
) {
  const instance = yield* instantiate(vt, {});
  const vtMemory = yield* Effect.try({
    try: () => exportedMemory(instance.exports),
    catch: (cause) => new GhosttyUnavailable({ reason: "abi", cause }),
  });
  const deliver = {
    to: (_userdata: number, _data: string): void => {},
  };
  const trampoline = yield* instantiate(pty, {
    env: {
      t3_write_pty: (
        _terminal: number,
        userdata: number,
        pointer: number,
        length: number
      ) => {
        if (length > 0) {
          deliver.to(
            userdata,
            textDecoder.decode(new Uint8Array(vtMemory.buffer, pointer, length))
          );
        }
      },
    },
  });

  return yield* Effect.try({
    try: () =>
      runtimeOf(instance, (_runtime, writers) => {
        const writePty = trampoline.exports.ghostty_write_pty;
        const table = instance.exports.__indirect_function_table;

        if (
          !Predicate.isFunction(writePty) ||
          !(table instanceof WebAssembly.Table)
        ) {
          return missing("callback table");
        }

        const index = table.length;

        table.grow(1);
        table.set(index, writePty);
        deliver.to = (userdata, data) => {
          writers.get(userdata)?.(data);
        };

        return index;
      }),
    catch: (cause) => new GhosttyUnavailable({ reason: "abi", cause }),
  });
});

const fetched = (url: string) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url);

      if (!response.ok) {
        throw new Error(
          `GhosttyRuntime: ${url} answered ${String(response.status)}`
        );
      }

      return await response.arrayBuffer();
    },
    catch: (cause) => new GhosttyUnavailable({ reason: "fetch", cause }),
  });

const loadOnce = Effect.gen(function* () {
  const [vt, pty] = yield* Effect.all([fetched(vtUrl), fetched(ptyUrl)], {
    concurrency: 2,
  });

  return yield* makeGhosttyRuntime(vt, pty);
});

const loading = Semaphore.makeUnsafe(1);

let loaded: Option.Option<GhosttyRuntime> = Option.none();

export const ghosttyRuntime: Effect.Effect<GhosttyRuntime, GhosttyUnavailable> =
  loading.withPermits(1)(
    Effect.suspend(() =>
      Option.match(loaded, {
        onSome: Effect.succeed,
        onNone: () =>
          Effect.tap(loadOnce, (runtime) =>
            Effect.sync(() => {
              loaded = Option.some(runtime);
            })
          ),
      })
    )
  );
