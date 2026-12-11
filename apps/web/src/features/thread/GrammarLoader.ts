import type { tokenize as GrammarFactory } from "@twinkleplop/json";
import { Effect, Option, Schema } from "effect";

export const GrammarName = Schema.Literals([
  "bash",
  "c",
  "cpp",
  "css",
  "dockerfile",
  "dotenv",
  "go",
  "graphql",
  "html",
  "http",
  "ini",
  "javascript",
  "json",
  "jsonc",
  "markdown",
  "powershell",
  "python",
  "rust",
  "shellsession",
  "sql",
  "svelte",
  "toml",
  "tsx",
  "typescript",
  "yaml",
]);

export type GrammarName = typeof GrammarName.Type;

export class GrammarUnavailable extends Schema.TaggedError<GrammarUnavailable>()(
  "GrammarUnavailable",
  { grammar: GrammarName, cause: Schema.Defect() }
) {}

export interface GrammarSpans {
  readonly types: ReadonlyArray<string>;
  readonly spans: Uint32Array;
}

export type GrammarTokenizer = (text: string) => Option.Option<GrammarSpans>;

interface GrammarModule {
  readonly tokenize: typeof GrammarFactory;
}

const GRAMMAR_MODULES: Readonly<
  Record<GrammarName, () => Promise<GrammarModule>>
> = {
  bash: async () => await import("@twinkleplop/bash"),
  c: async () => await import("@twinkleplop/c"),
  cpp: async () => await import("@twinkleplop/cpp"),
  css: async () => await import("@twinkleplop/css"),
  dockerfile: async () => await import("@twinkleplop/dockerfile"),
  dotenv: async () => await import("@twinkleplop/dotenv"),
  go: async () => await import("@twinkleplop/go"),
  graphql: async () => await import("@twinkleplop/graphql"),
  html: async () => await import("@twinkleplop/html"),
  http: async () => await import("@twinkleplop/http"),
  ini: async () => await import("@twinkleplop/ini"),
  javascript: async () => await import("@twinkleplop/javascript"),
  json: async () => await import("@twinkleplop/json"),
  jsonc: async () => await import("@twinkleplop/jsonc"),
  markdown: async () => await import("@twinkleplop/markdown"),
  powershell: async () => await import("@twinkleplop/powershell"),
  python: async () => await import("@twinkleplop/python"),
  rust: async () => await import("@twinkleplop/rust"),
  shellsession: async () => await import("@twinkleplop/shellsession"),
  sql: async () => await import("@twinkleplop/sql"),
  svelte: async () => await import("@twinkleplop/svelte"),
  toml: async () => await import("@twinkleplop/toml"),
  tsx: async () => await import("@twinkleplop/tsx"),
  typescript: async () => await import("@twinkleplop/typescript"),
  yaml: async () => await import("@twinkleplop/yaml"),
};

const loadedGrammars = new Map<GrammarName, GrammarTokenizer>();

export const loadedGrammar = (
  grammar: GrammarName
): Option.Option<GrammarTokenizer> =>
  Option.fromUndefinedOr(loadedGrammars.get(grammar));

const tokenizerOf = (module: GrammarModule): GrammarTokenizer => {
  const tokenize = module.tokenize();

  return Option.liftThrowable((text: string): GrammarSpans => {
    const { token_types, tokens } = tokenize(text);

    return { types: token_types, spans: tokens };
  });
};

export const loadGrammar = Effect.fn("GrammarLoader.loadGrammar")(function* (
  grammar: GrammarName
) {
  const known = loadedGrammars.get(grammar);

  if (known !== undefined) {
    return known;
  }

  const module = yield* Effect.tryPromise({
    try: async () => await GRAMMAR_MODULES[grammar](),
    catch: (cause) => new GrammarUnavailable({ grammar, cause }),
  });
  const tokenizer = loadedGrammars.get(grammar) ?? tokenizerOf(module);

  loadedGrammars.set(grammar, tokenizer);

  return tokenizer;
});
