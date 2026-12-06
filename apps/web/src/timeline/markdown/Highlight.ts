import { Duration, Effect, Option, Schema, Stream } from "effect";
import type { HighlighterCore, LanguageRegistration } from "shiki/core";

interface GrammarModule {
  readonly default: ReadonlyArray<LanguageRegistration>;
}

const GRAMMARS = {
  bash: async () => await import("shiki/langs/bash.mjs"),
  c: async () => await import("shiki/langs/c.mjs"),
  cpp: async () => await import("shiki/langs/cpp.mjs"),
  css: async () => await import("shiki/langs/css.mjs"),
  diff: async () => await import("shiki/langs/diff.mjs"),
  dockerfile: async () => await import("shiki/langs/dockerfile.mjs"),
  go: async () => await import("shiki/langs/go.mjs"),
  html: async () => await import("shiki/langs/html.mjs"),
  java: async () => await import("shiki/langs/java.mjs"),
  javascript: async () => await import("shiki/langs/javascript.mjs"),
  json: async () => await import("shiki/langs/json.mjs"),
  jsonc: async () => await import("shiki/langs/jsonc.mjs"),
  jsx: async () => await import("shiki/langs/jsx.mjs"),
  markdown: async () => await import("shiki/langs/markdown.mjs"),
  nix: async () => await import("shiki/langs/nix.mjs"),
  python: async () => await import("shiki/langs/python.mjs"),
  ruby: async () => await import("shiki/langs/ruby.mjs"),
  rust: async () => await import("shiki/langs/rust.mjs"),
  sql: async () => await import("shiki/langs/sql.mjs"),
  swift: async () => await import("shiki/langs/swift.mjs"),
  toml: async () => await import("shiki/langs/toml.mjs"),
  tsx: async () => await import("shiki/langs/tsx.mjs"),
  typescript: async () => await import("shiki/langs/typescript.mjs"),
  xml: async () => await import("shiki/langs/xml.mjs"),
  yaml: async () => await import("shiki/langs/yaml.mjs"),
} satisfies Readonly<Record<string, () => Promise<GrammarModule>>>;

type Language = keyof typeof GRAMMARS;

const ALIASES = new Map([
  ["sh", "bash"],
  ["shell", "bash"],
  ["shellscript", "bash"],
  ["zsh", "bash"],
  ["console", "bash"],
  ["c++", "cpp"],
  ["docker", "dockerfile"],
  ["golang", "go"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["json5", "jsonc"],
  ["md", "markdown"],
  ["patch", "diff"],
  ["py", "python"],
  ["rb", "ruby"],
  ["rs", "rust"],
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["yml", "yaml"],
  ["svg", "xml"],
]);

const isLanguage = (name: string): name is Language =>
  Object.hasOwn(GRAMMARS, name);

export const languageOf = (fenceLanguage: string): Option.Option<Language> => {
  const name = fenceLanguage.trim().toLowerCase();
  const canonical = ALIASES.get(name) ?? name;

  return isLanguage(canonical) ? Option.some(canonical) : Option.none();
};

export class HighlightLoadError extends Schema.TaggedError<HighlightLoadError>()(
  "HighlightLoadError",
  { language: Schema.String, cause: Schema.Defect() }
) {}

const LIGHT_THEME = "github-light-default";

const DARK_THEME = "github-dark-default";

export type Highlighter = Pick<
  HighlighterCore,
  "codeToTokens" | "getLoadedLanguages"
>;

const cores = new Map<"core", Promise<HighlighterCore>>();

const ready = new Map<"core", Highlighter>();

export const setHighlighter = (highlighter: Highlighter): void => {
  ready.set("core", highlighter);
};

const grammarLoads = new Map<Language, Promise<void>>();

const createCore = async (): Promise<HighlighterCore> => {
  const [core, engine, light, dark] = await Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("shiki/themes/github-light-default.mjs"),
    import("shiki/themes/github-dark-default.mjs"),
  ]);

  const highlighter = await core.createHighlighterCore({
    themes: [light.default, dark.default],
    langs: [],
    engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
  });

  ready.set("core", highlighter);

  return highlighter;
};

const loadCore = async (): Promise<HighlighterCore> => {
  const existing = cores.get("core");

  if (existing !== undefined) {
    return await existing;
  }

  const created = createCore();

  cores.set("core", created);

  try {
    return await created;
  } catch (error) {
    cores.delete("core");

    throw error;
  }
};

const loadGrammarOnce = async (language: Language): Promise<void> => {
  const [core, grammar] = await Promise.all([loadCore(), GRAMMARS[language]()]);

  await core.loadLanguage(...grammar.default);
};

const loadGrammar = async (language: Language): Promise<void> => {
  const existing = grammarLoads.get(language);

  if (existing !== undefined) {
    await existing;

    return;
  }

  const load = loadGrammarOnce(language);

  grammarLoads.set(language, load);

  try {
    await load;
  } catch (error) {
    grammarLoads.delete(language);

    throw error;
  }
};

export const GRAMMAR_LOAD_TIMEOUT = Duration.seconds(30);

const forgetLoad = (language: Language) => {
  grammarLoads.delete(language);

  if (!ready.has("core")) {
    cores.delete("core");
  }
};

export const loadLanguage = (
  language: string
): Effect.Effect<void, HighlightLoadError> =>
  Option.match(languageOf(language), {
    onNone: () =>
      Effect.fail(
        new HighlightLoadError({
          language,
          cause: "Cairn ships no grammar for it.",
        })
      ),
    onSome: (known) =>
      Effect.tryPromise({
        try: async () => {
          await loadGrammar(known);
        },
        catch: (cause) => new HighlightLoadError({ language, cause }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: GRAMMAR_LOAD_TIMEOUT,
          orElse: () =>
            Effect.sync(() => {
              forgetLoad(known);
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  new HighlightLoadError({
                    language,
                    cause: "The grammar did not load within 30 seconds.",
                  })
                )
              )
            ),
        })
      ),
  });

export interface Token {
  readonly content: string;
  readonly light: Option.Option<string>;
  readonly dark: Option.Option<string>;
}

export type TokenLines = ReadonlyArray<ReadonlyArray<Token>>;

const COLOR = /^#[0-9a-fA-F]{3,8}$/u;

const colorOf = (value: string | undefined): Option.Option<string> =>
  value !== undefined && COLOR.test(value) ? Option.some(value) : Option.none();

const TOKEN_CACHE_ENTRIES = 500;

const TOKEN_CACHE_BYTES = 50 * 1024 * 1024;

const TOKEN_OVERHEAD_BYTES = 96;

interface Cached {
  readonly language: string;
  readonly lines: TokenLines;
  readonly bytes: number;
}

const tokenCache = { entries: new Map<string, Cached>(), bytes: 0 };

const approximateBytes = (lines: TokenLines): number => {
  let bytes = 0;

  for (const line of lines) {
    for (const token of line) {
      bytes += TOKEN_OVERHEAD_BYTES + token.content.length * 2;
    }
  }

  return bytes;
};

const recall = (code: string, language: string): Option.Option<TokenLines> => {
  const cached = tokenCache.entries.get(code);

  if (cached?.language !== language) {
    return Option.none();
  }

  tokenCache.entries.delete(code);
  tokenCache.entries.set(code, cached);

  return Option.some(cached.lines);
};

const remember = (code: string, language: string, lines: TokenLines): void => {
  const bytes = approximateBytes(lines);
  const replaced = tokenCache.entries.get(code);

  if (bytes > TOKEN_CACHE_BYTES) {
    return;
  }

  if (replaced !== undefined) {
    tokenCache.entries.delete(code);
    tokenCache.bytes -= replaced.bytes;
  }

  for (const [oldest, cached] of tokenCache.entries) {
    if (
      tokenCache.entries.size < TOKEN_CACHE_ENTRIES &&
      tokenCache.bytes + bytes <= TOKEN_CACHE_BYTES
    ) {
      break;
    }

    tokenCache.entries.delete(oldest);
    tokenCache.bytes -= cached.bytes;
  }

  tokenCache.entries.set(code, { language, lines, bytes });
  tokenCache.bytes += bytes;
};

type GrammarState = NonNullable<
  ReturnType<Highlighter["codeToTokens"]>["grammarState"]
>;

export const SLICE_CHARS = 1000;

const SLICE_PAUSE = Duration.millis(1);

interface Slice {
  readonly lines: TokenLines;
  readonly state: Option.Option<GrammarState>;
}

const tokenizeSlice = (
  highlighter: Highlighter,
  code: string,
  language: string,
  state: Option.Option<GrammarState>
): Option.Option<Slice> =>
  Option.liftThrowable(() => {
    const options = {
      lang: language,
      themes: { light: LIGHT_THEME, dark: DARK_THEME },
      defaultColor: false as const,
    };

    const result = highlighter.codeToTokens(
      code,
      Option.match(state, {
        onNone: () => options,
        onSome: (grammarState) => ({ ...options, grammarState }),
      })
    );

    return {
      state: Option.fromUndefinedOr(result.grammarState),
      lines: result.tokens.map((line) =>
        line.map((token) => ({
          content: token.content,
          light: colorOf(token.htmlStyle?.["--shiki-light"]),
          dark: colorOf(token.htmlStyle?.["--shiki-dark"]),
        }))
      ),
    };
  })();

const sliceEnd = (lines: ReadonlyArray<string>, start: number): number => {
  let end = start + 1;
  let chars = (lines[start] ?? "").length;

  while (
    end < lines.length &&
    chars + (lines[end] ?? "").length < SLICE_CHARS
  ) {
    chars += (lines[end] ?? "").length + 1;
    end += 1;
  }

  return end;
};

const loadedHighlighter = (language: string): Option.Option<Highlighter> =>
  Option.filter(Option.fromUndefinedOr(ready.get("core")), (highlighter) =>
    highlighter.getLoadedLanguages().includes(language)
  );

interface Progress extends Slice {
  readonly language: string;
}

const PROGRESS_ENTRIES = 32;

const inProgress = new Map<string, Progress>();

const progressOf = (code: string, language: string): Option.Option<Progress> =>
  Option.filter(
    Option.fromUndefinedOr(inProgress.get(code)),
    (progress) => progress.language === language
  );

const keepProgress = (code: string, progress: Progress): void => {
  inProgress.delete(code);
  inProgress.set(code, progress);

  const oldest = inProgress.keys().next();

  if (inProgress.size > PROGRESS_ENTRIES && oldest.done !== true) {
    inProgress.delete(oldest.value);
  }
};

const nextSlice = (code: string, language: string): Option.Option<number> => {
  if (Option.isSome(recall(code, language))) {
    return Option.none();
  }

  return Option.flatMap(loadedHighlighter(language), (highlighter) => {
    const lines = code.split("\n");

    const progress = Option.getOrElse(progressOf(code, language), () => ({
      language,
      lines: [],
      state: Option.none(),
    }));

    const start = progress.lines.length;
    const end = sliceEnd(lines, start);

    return Option.map(
      tokenizeSlice(
        highlighter,
        lines.slice(start, end).join("\n"),
        language,
        progress.state
      ),
      (slice) => {
        const done = [...progress.lines, ...slice.lines];

        if (end < lines.length) {
          keepProgress(code, { language, lines: done, state: slice.state });
        } else {
          inProgress.delete(code);
          remember(code, language, done);
        }

        return end;
      }
    );
  });
};

export const cachedTokensOf = (
  code: string,
  language: string
): Option.Option<TokenLines> =>
  Option.orElse(recall(code, language), () =>
    Option.map(progressOf(code, language), (progress) => progress.lines)
  );

export const readyTokensOf = (
  code: string,
  language: string
): Option.Option<TokenLines> =>
  Option.orElse(cachedTokensOf(code, language), () =>
    code.length > SLICE_CHARS
      ? Option.none()
      : Option.flatMap(nextSlice(code, language), () => recall(code, language))
  );

export const sliceTokens = (
  code: string,
  language: string
): Stream.Stream<number> =>
  Stream.unfold(undefined, () =>
    Effect.gen(function* () {
      yield* Effect.sleep(SLICE_PAUSE);

      return Option.getOrUndefined(
        Option.map(
          nextSlice(code, language),
          (lines) => [lines, undefined] as const
        )
      );
    })
  );

export type HighlightStage = "loaded" | "sliced";

export const highlightStages = (
  language: string,
  code: Option.Option<string>
): Stream.Stream<HighlightStage, HighlightLoadError> =>
  Stream.fromEffect(Effect.as(loadLanguage(language), "loaded" as const)).pipe(
    Stream.concat(
      Option.match(code, {
        onNone: () => Stream.empty,
        onSome: (text) =>
          Stream.map(sliceTokens(text, language), () => "sliced" as const),
      })
    )
  );
