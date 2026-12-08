import { Effect, Option, Schema } from "effect";

export class UsageError extends Schema.TaggedError<UsageError>()("UsageError", {
  message: Schema.String,
  command: Schema.String,
}) {}

export interface ArgSpec {
  readonly command: string;
  readonly options: ReadonlyArray<string>;
  readonly switches: ReadonlyArray<string>;
}

export interface ParsedArgs {
  readonly command: string;
  readonly positionals: ReadonlyArray<string>;
  readonly options: ReadonlyMap<string, string>;
  readonly switches: ReadonlySet<string>;
}

export const HELP_SWITCH = "help";

const flagNameOf = (token: string): Option.Option<string> =>
  token.startsWith("--") && token.length > 2
    ? Option.some(token.slice(2))
    : Option.none();

export const parseArgs = Effect.fn("Args.parseArgs")(function* (
  argv: ReadonlyArray<string>,
  spec: ArgSpec
) {
  const positionals: Array<string> = [];
  const options = new Map<string, string>();
  const switches = new Set<string>();
  const known = new Set(spec.options);
  const flags = new Set([...spec.switches, HELP_SWITCH]);
  let index = 0;
  let literal = false;

  while (index < argv.length) {
    const token = argv[index] ?? "";

    index += 1;

    if (literal) {
      positionals.push(token);

      continue;
    }

    if (token === "--") {
      literal = true;

      continue;
    }

    if (token === "-h") {
      switches.add(HELP_SWITCH);

      continue;
    }

    const flag = flagNameOf(token);

    if (Option.isNone(flag)) {
      positionals.push(token);

      continue;
    }

    const equals = flag.value.indexOf("=");
    const name = equals === -1 ? flag.value : flag.value.slice(0, equals);

    if (flags.has(name) && equals === -1) {
      switches.add(name);

      continue;
    }

    if (!known.has(name)) {
      return yield* new UsageError({
        message: `cairn ${spec.command} does not take --${name}. Run cairn ${spec.command} --help for its options.`,
        command: spec.command,
      });
    }

    if (equals !== -1) {
      options.set(name, flag.value.slice(equals + 1));

      continue;
    }

    const value = argv[index];

    if (value === undefined || value.startsWith("--")) {
      return yield* new UsageError({
        message: `cairn ${spec.command} needs a value after --${name}.`,
        command: spec.command,
      });
    }

    index += 1;
    options.set(name, value);
  }

  return {
    command: spec.command,
    positionals,
    options,
    switches,
  } satisfies ParsedArgs;
});

export const optionOf = (
  parsed: ParsedArgs,
  name: string
): Option.Option<string> => Option.fromUndefinedOr(parsed.options.get(name));

export const hasSwitch = (parsed: ParsedArgs, name: string): boolean =>
  parsed.switches.has(name);

export const positionalAt = (
  parsed: ParsedArgs,
  index: number
): Option.Option<string> => Option.fromUndefinedOr(parsed.positionals[index]);

export const requirePositional = Effect.fn("Args.requirePositional")(function* (
  parsed: ParsedArgs,
  index: number,
  what: string
) {
  const value = positionalAt(parsed, index);

  if (Option.isNone(value)) {
    return yield* new UsageError({
      message: `cairn ${parsed.command} needs ${what}.`,
      command: parsed.command,
    });
  }

  return value.value;
});

export const decodeOption = Effect.fn("Args.decodeOption")(function* <
  S extends Schema.Top & {
    readonly DecodingServices: never;
    readonly Encoded: string;
  },
>(parsed: ParsedArgs, name: string, schema: S, expected: string) {
  const raw = optionOf(parsed, name);

  if (Option.isNone(raw)) {
    return Option.none<S["Type"]>();
  }

  const decoded = Schema.decodeOption(schema)(raw.value);

  if (Option.isNone(decoded)) {
    return yield* new UsageError({
      message: `cairn ${parsed.command} refused --${name} ${raw.value}: it must be ${expected}.`,
      command: parsed.command,
    });
  }

  return Option.some<S["Type"]>(decoded.value);
});

export const PortNumber = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: 65_535 })
);
