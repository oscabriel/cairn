import { Option } from "effect";

import { loadedGrammar } from "./GrammarLoader.ts";
import type {
  GrammarName,
  GrammarSpans,
  GrammarTokenizer,
} from "./GrammarLoader.ts";
import { recentCache } from "./RecentCache.ts";

export type TokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "function"
  | "type"
  | "constant"
  | "property"
  | "variable"
  | "operator"
  | "punctuation"
  | "tag"
  | "attribute"
  | "inserted"
  | "deleted"
  | "meta"
  | "heading"
  | "regex"
  | "strong"
  | "emphasis";

export interface HighlightToken {
  readonly kind: TokenKind;
  readonly text: string;
}

export type HighlightLine = ReadonlyArray<HighlightToken>;

export type Language =
  | "typescript"
  | "bash"
  | "json"
  | "yaml"
  | "toml"
  | "css"
  | "html"
  | "python"
  | "rust"
  | "go"
  | "sql"
  | "diff"
  | "markdown"
  | "text";

const ALIASES: Readonly<Record<string, Language>> = {
  ts: "typescript",
  typescript: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "typescript",
  javascript: "typescript",
  jsx: "typescript",
  mjs: "typescript",
  cjs: "typescript",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  shell: "bash",
  console: "bash",
  shellscript: "bash",
  json: "json",
  jsonc: "json",
  json5: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "toml",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  vue: "html",
  py: "python",
  python: "python",
  rs: "rust",
  rust: "rust",
  go: "go",
  golang: "go",
  sql: "sql",
  diff: "diff",
  patch: "diff",
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  text: "text",
  plaintext: "text",
};

export const languageOf = (name: string): Language =>
  ALIASES[name.trim().toLowerCase()] ?? "text";

export const languageOfPath = (path: string): Language => {
  const base = path.split("/").at(-1) ?? path;
  const dot = base.lastIndexOf(".");

  if (base === "Dockerfile" || base.endsWith(".sh") || base === ".zshrc") {
    return "bash";
  }

  return dot === -1 ? "text" : languageOf(base.slice(dot + 1));
};

interface Rule {
  readonly kind: TokenKind | "word";
  readonly pattern: RegExp;
}

const rule = (kind: TokenKind | "word", source: string, flags = ""): Rule => ({
  kind,
  pattern: new RegExp(source, `y${flags}`),
});

const words = (list: string): ReadonlySet<string> =>
  new Set(list.split(" ").filter((word) => word !== ""));

interface BuiltInRules {
  readonly rules: ReadonlyArray<Rule>;
  readonly keywords: ReadonlySet<string>;
  readonly constants: ReadonlySet<string>;
  readonly caseInsensitive: boolean;
  readonly typesCapitalized: boolean;
}

const builtInRules = (
  rules: ReadonlyArray<Rule>,
  keywords: string,
  constants: string,
  options: { caseInsensitive?: boolean; typesCapitalized?: boolean } = {}
): BuiltInRules => ({
  rules,
  keywords: words(keywords),
  constants: words(constants),
  caseInsensitive: options.caseInsensitive ?? false,
  typesCapitalized: options.typesCapitalized ?? true,
});

const NUMBER = rule(
  "number",
  String.raw`(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)n?\b`
);
const DOUBLE_QUOTED = rule("string", String.raw`"(?:[^"\\\n]|\\.)*"?`);
const SINGLE_QUOTED = rule("string", String.raw`'(?:[^'\\\n]|\\.)*'?`);
const WORD = rule("word", String.raw`[A-Za-z_$][\w$]*`);
const OPERATOR = rule("operator", String.raw`[+\-*/%=<>!&|^~?:]+`);
const PUNCTUATION = rule("punctuation", String.raw`[{}()[\];,.]`);
const SLASH_COMMENT = rule("comment", String.raw`\/\/[^\n]*`);
const BLOCK_COMMENT = rule("comment", String.raw`\/\*[\s\S]*?(?:\*\/|$)`);
const HASH_COMMENT = rule("comment", String.raw`#[^\n]*`);

const TYPESCRIPT = builtInRules(
  [
    SLASH_COMMENT,
    BLOCK_COMMENT,
    rule("string", String.raw`\x60(?:[^\x60\\]|\\.)*\x60?`),
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    rule("meta", String.raw`@[A-Za-z_]\w*`),
    NUMBER,
    WORD,
    OPERATOR,
    PUNCTUATION,
  ],
  "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let namespace new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield",
  "true false null undefined NaN Infinity"
);

const BASH = builtInRules(
  [
    rule("comment", String.raw`(?:^|(?<=\s))#[^\n]*`, "m"),
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    rule("variable", String.raw`\$(?:\{[^}\n]*\}?|\w+|[@*#?$!0-9-])`),
    rule("operator", String.raw`&&|\|\||[|&;<>]+`),
    rule("attribute", String.raw`(?<=\s)--?[\w-]+`),
    NUMBER,
    rule("word", String.raw`[A-Za-z_][\w.-]*`),
    PUNCTUATION,
  ],
  "if then else elif fi for while until do done case esac function in return export local readonly declare unset source alias set shift break continue exit eval exec trap select time",
  "true false",
  { typesCapitalized: false }
);

const JSON_RULES = builtInRules(
  [
    SLASH_COMMENT,
    BLOCK_COMMENT,
    rule("property", String.raw`"(?:[^"\\\n]|\\.)*"(?=\s*:)`),
    DOUBLE_QUOTED,
    rule("number", String.raw`-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?`),
    WORD,
    PUNCTUATION,
    rule("operator", ":"),
  ],
  "",
  "true false null",
  { typesCapitalized: false }
);

const YAML = builtInRules(
  [
    HASH_COMMENT,
    rule(
      "property",
      String.raw`(?<=^\s*(?:-\s+)?)[\w.$/-]+(?=\s*:(?:\s|$))`,
      "m"
    ),
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    rule("meta", String.raw`^---$|^\.\.\.$`, "m"),
    NUMBER,
    WORD,
    rule("punctuation", String.raw`[:\-|>[\]{},]`),
  ],
  "",
  "true false null yes no on off",
  { typesCapitalized: false }
);

const TOML = builtInRules(
  [
    HASH_COMMENT,
    rule("heading", String.raw`^\s*\[\[?[^\]\n]*\]\]?`, "m"),
    rule("property", String.raw`(?<=^\s*)[\w.-]+(?=\s*=)`, "m"),
    rule("string", String.raw`"""[\s\S]*?(?:"""|$)`),
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    NUMBER,
    WORD,
    rule("punctuation", String.raw`[=[\]{},]`),
  ],
  "",
  "true false",
  { typesCapitalized: false }
);

const CSS = builtInRules(
  [
    BLOCK_COMMENT,
    SLASH_COMMENT,
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    rule("keyword", String.raw`@[\w-]+`),
    rule("property", String.raw`--?[\w-]+(?=\s*:)|[a-z-]+(?=\s*:[^:])`),
    rule("constant", String.raw`#[\da-fA-F]{3,8}\b`),
    rule(
      "number",
      String.raw`-?\d*\.?\d+(?:px|rem|em|%|vh|vw|s|ms|deg|fr|ch|ex)?\b`
    ),
    rule("tag", String.raw`[.#][\w-]+`),
    rule("function", String.raw`[\w-]+(?=\()`),
    rule("word", String.raw`[\w-]+`),
    rule("punctuation", String.raw`[{}():;,>+~*[\]=]`),
  ],
  "important",
  "inherit initial unset none auto",
  { typesCapitalized: false }
);

const HTML = builtInRules(
  [
    rule("comment", String.raw`<!--[\s\S]*?(?:-->|$)`),
    rule("meta", String.raw`<![^>]*>?`),
    rule("tag", String.raw`<\/?[\w:-]+|\/?>`),
    rule("attribute", String.raw`[\w:@.-]+(?==)`),
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    rule("constant", String.raw`&[#\w]+;`),
    rule("plain", String.raw`[^<&"'=\s]+`),
    rule("operator", "="),
  ],
  "",
  "",
  { typesCapitalized: false }
);

const PYTHON = builtInRules(
  [
    HASH_COMMENT,
    rule("string", String.raw`[rbfuRBFU]{0,2}"""[\s\S]*?(?:"""|$)`),
    rule("string", String.raw`[rbfuRBFU]{0,2}'''[\s\S]*?(?:'''|$)`),
    rule("string", String.raw`[rbfuRBFU]{0,2}"(?:[^"\\\n]|\\.)*"?`),
    rule("string", String.raw`[rbfuRBFU]{0,2}'(?:[^'\\\n]|\\.)*'?`),
    rule("meta", String.raw`@[\w.]+`),
    NUMBER,
    WORD,
    OPERATOR,
    PUNCTUATION,
  ],
  "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self",
  "True False None"
);

const RUST = builtInRules(
  [
    SLASH_COMMENT,
    BLOCK_COMMENT,
    rule("string", String.raw`b?"(?:[^"\\]|\\.)*"?`),
    rule("variable", String.raw`'[a-z_]\w*\b(?!')`),
    rule("string", String.raw`b?'(?:[^'\\\n]|\\.)'`),
    rule("function", String.raw`[a-z_]\w*!`),
    rule("meta", String.raw`#!?\[[^\]\n]*\]?`),
    NUMBER,
    WORD,
    OPERATOR,
    PUNCTUATION,
  ],
  "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
  "true false None Some Ok Err"
);

const GO = builtInRules(
  [
    SLASH_COMMENT,
    BLOCK_COMMENT,
    rule("string", String.raw`\x60[^\x60]*\x60?`),
    DOUBLE_QUOTED,
    SINGLE_QUOTED,
    NUMBER,
    WORD,
    OPERATOR,
    PUNCTUATION,
  ],
  "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
  "true false nil iota"
);

const SQL = builtInRules(
  [
    rule("comment", String.raw`--[^\n]*`),
    BLOCK_COMMENT,
    SINGLE_QUOTED,
    rule("property", String.raw`"(?:[^"\n])*"?`),
    NUMBER,
    WORD,
    OPERATOR,
    PUNCTUATION,
  ],
  "select from where and or not insert into values update set delete create table index view drop alter add column primary key foreign references join left right inner outer full on as group by order having limit offset union all distinct case when then else end is in like between exists returning with default unique check if begin commit rollback transaction",
  "null true false",
  { caseInsensitive: true, typesCapitalized: false }
);

const MARKDOWN = builtInRules(
  [
    rule("heading", String.raw`^#{1,6}\s[^\n]*`, "m"),
    rule("string", String.raw`\x60[^\x60\n]+\x60`),
    rule("keyword", String.raw`\*\*[^*\n]+\*\*|__[^_\n]+__`),
    rule("constant", String.raw`\[[^\]\n]*\]\([^)\n]*\)`),
    rule("punctuation", String.raw`^\s*(?:[-*+]|\d+\.)\s`, "m"),
    rule("comment", String.raw`^>[^\n]*`, "m"),
    rule("plain", String.raw`[^\n#\x60*_[>\-+\d]+`),
  ],
  "",
  "",
  { typesCapitalized: false }
);

const BUILT_IN_RULES: Readonly<
  Record<Exclude<Language, "diff" | "text">, BuiltInRules>
> = {
  typescript: TYPESCRIPT,
  bash: BASH,
  json: JSON_RULES,
  yaml: YAML,
  toml: TOML,
  css: CSS,
  html: HTML,
  python: PYTHON,
  rust: RUST,
  go: GO,
  sql: SQL,
  markdown: MARKDOWN,
};

export const HIGHLIGHT_LIMIT_CHARS = 200_000;

const nextNonSpace = (text: string, from: number): string => {
  for (let index = from; index < text.length; index += 1) {
    const char = text[index] ?? "";

    if (char !== " " && char !== "\t") {
      return char;
    }
  }

  return "";
};

const wordKind = (
  shown: BuiltInRules,
  word: string,
  text: string,
  end: number,
  lineStart: boolean
): TokenKind => {
  const key = shown.caseInsensitive ? word.toLowerCase() : word;

  if (shown.keywords.has(key)) {
    return "keyword";
  }

  if (shown.constants.has(key)) {
    return "constant";
  }

  if (shown === BASH) {
    return lineStart ? "function" : "plain";
  }

  if (nextNonSpace(text, end) === "(") {
    return "function";
  }

  return shown.typesCapitalized && /^[A-Z]/u.test(word) ? "type" : "plain";
};

const atLineStart = (text: string, index: number): boolean => {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const char = text[cursor] ?? "";

    if (char === "\n") {
      return true;
    }

    if (char === "|" || char === ";" || char === "&" || char === "(") {
      return true;
    }

    if (char !== " " && char !== "\t") {
      return false;
    }
  }

  return true;
};

const tokenize = (
  text: string,
  shown: BuiltInRules
): ReadonlyArray<HighlightToken> => {
  const tokens: Array<HighlightToken> = [];
  let plain = "";
  let index = 0;

  const flushPlain = () => {
    if (plain !== "") {
      tokens.push({ kind: "plain", text: plain });
      plain = "";
    }
  };

  while (index < text.length) {
    let matched = false;

    for (const candidate of shown.rules) {
      candidate.pattern.lastIndex = index;
      const found = candidate.pattern.exec(text);

      if (found === null || found[0] === "") {
        continue;
      }

      const [value] = found;
      const kind =
        candidate.kind === "word"
          ? wordKind(
              shown,
              value,
              text,
              index + value.length,
              atLineStart(text, index)
            )
          : candidate.kind;

      if (kind === "plain") {
        plain += value;
      } else {
        flushPlain();
        tokens.push({ kind, text: value });
      }

      index += value.length;
      matched = true;
      break;
    }

    if (!matched) {
      plain += text[index] ?? "";
      index += 1;
    }
  }

  flushPlain();

  return tokens;
};

const splitLines = (
  tokens: ReadonlyArray<HighlightToken>
): ReadonlyArray<HighlightLine> => {
  const lines: Array<Array<HighlightToken>> = [[]];

  for (const token of tokens) {
    const parts = token.text.split("\n");

    for (const [offset, part] of parts.entries()) {
      if (offset > 0) {
        lines.push([]);
      }

      if (part !== "") {
        lines.at(-1)?.push({ kind: token.kind, text: part });
      }
    }
  }

  return lines;
};

const diffLine = (line: string): HighlightLine => {
  if (line === "") {
    return [];
  }

  if (line.startsWith("+++") || line.startsWith("---")) {
    return [{ kind: "heading", text: line }];
  }

  if (line.startsWith("@@")) {
    return [{ kind: "meta", text: line }];
  }

  if (line.startsWith("+")) {
    return [{ kind: "inserted", text: line }];
  }

  if (line.startsWith("-")) {
    return [{ kind: "deleted", text: line }];
  }

  return line.startsWith("diff ") || line.startsWith("index ")
    ? [{ kind: "heading", text: line }]
    : [{ kind: "plain", text: line }];
};

const plainLines = (text: string): ReadonlyArray<HighlightLine> =>
  text
    .split("\n")
    .map((line): HighlightLine =>
      line === "" ? [] : [{ kind: "plain", text: line }]
    );

export const HIGHLIGHT_CACHE_LIMIT = 300;

const highlightCache = recentCache<ReadonlyArray<HighlightLine>>(
  HIGHLIGHT_CACHE_LIMIT
);

export const highlightCacheSize = (): number => highlightCache.size();

const highlightNow = (
  text: string,
  language: Language
): ReadonlyArray<HighlightLine> => {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;

  if (language === "diff") {
    return body.split("\n").map(diffLine);
  }

  if (language === "text" || body.length > HIGHLIGHT_LIMIT_CHARS) {
    return plainLines(body);
  }

  return splitLines(tokenize(body, BUILT_IN_RULES[language]));
};

export const highlight = (
  text: string,
  language: Language
): ReadonlyArray<HighlightLine> =>
  highlightCache.get(`${language}\u0000${text}`, () =>
    highlightNow(text, language)
  );

export const lineText = (line: HighlightLine): string =>
  line.map((token) => token.text).join("");

const GRAMMAR_ALIASES: ReadonlyMap<string, GrammarName> = new Map([
  ["ts", "typescript"],
  ["typescript", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["tsx", "tsx"],
  ["jsx", "tsx"],
  ["js", "javascript"],
  ["javascript", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["json", "json"],
  ["jsonc", "jsonc"],
  ["json5", "jsonc"],
  ["css", "css"],
  ["html", "html"],
  ["htm", "html"],
  ["xhtml", "html"],
  ["sh", "bash"],
  ["bash", "bash"],
  ["zsh", "bash"],
  ["shell", "bash"],
  ["shellscript", "bash"],
  ["console", "shellsession"],
  ["shellsession", "shellsession"],
  ["terminal", "shellsession"],
  ["py", "python"],
  ["python", "python"],
  ["rs", "rust"],
  ["rust", "rust"],
  ["go", "go"],
  ["golang", "go"],
  ["c", "c"],
  ["h", "c"],
  ["cpp", "cpp"],
  ["c++", "cpp"],
  ["cc", "cpp"],
  ["cxx", "cpp"],
  ["hpp", "cpp"],
  ["hh", "cpp"],
  ["sql", "sql"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["toml", "toml"],
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["dockerfile", "dockerfile"],
  ["docker", "dockerfile"],
  ["containerfile", "dockerfile"],
  ["graphql", "graphql"],
  ["gql", "graphql"],
  ["powershell", "powershell"],
  ["pwsh", "powershell"],
  ["ps1", "powershell"],
  ["ini", "ini"],
  ["cfg", "ini"],
  ["gitconfig", "ini"],
  ["editorconfig", "ini"],
  ["systemd", "ini"],
  ["dotenv", "dotenv"],
  ["env", "dotenv"],
  ["http", "http"],
  ["svelte", "svelte"],
]);

export const grammarOf = (fence: string): Option.Option<GrammarName> =>
  Option.fromUndefinedOr(GRAMMAR_ALIASES.get(fence.trim().toLowerCase()));

const GRAMMAR_TOKEN_KINDS: ReadonlyMap<string, TokenKind> = new Map([
  ["keyword", "keyword"],
  ["svelte_block", "keyword"],
  ["svelte_directive", "keyword"],
  ["string", "string"],
  ["template", "string"],
  ["plain_scalar", "string"],
  ["code", "string"],
  ["code_open", "string"],
  ["code_close", "string"],
  ["code_block", "string"],
  ["raw_code_block", "string"],
  ["regex", "regex"],
  ["number", "number"],
  ["unit", "number"],
  ["datetime", "number"],
  ["bit", "number"],
  ["comment", "comment"],
  ["function", "function"],
  ["builtin", "function"],
  ["type", "type"],
  ["class_name", "type"],
  ["namespace", "type"],
  ["constant", "constant"],
  ["boolean", "constant"],
  ["null", "constant"],
  ["variant", "constant"],
  ["string_escape", "constant"],
  ["escape", "constant"],
  ["entity", "constant"],
  ["format", "constant"],
  ["link_text", "constant"],
  ["link_text_open", "constant"],
  ["link_text_close", "constant"],
  ["url", "constant"],
  ["url_link", "constant"],
  ["url_title", "constant"],
  ["autolink", "constant"],
  ["autolink_open", "constant"],
  ["autolink_close", "constant"],
  ["property", "property"],
  ["variable", "variable"],
  ["css_variable", "variable"],
  ["lifetime", "variable"],
  ["operator", "operator"],
  ["block_scalar_header", "operator"],
  ["punctuation", "punctuation"],
  ["expression", "punctuation"],
  ["array_table_header", "punctuation"],
  ["code_fence", "punctuation"],
  ["list_marker", "punctuation"],
  ["blockquote_marker", "punctuation"],
  ["task_marker", "punctuation"],
  ["front_matter_marker", "punctuation"],
  ["hr", "punctuation"],
  ["hard_break", "punctuation"],
  ["tag_name", "tag"],
  ["selector", "tag"],
  ["selector_class", "tag"],
  ["selector_id", "tag"],
  ["attr_name", "attribute"],
  ["selector_pseudo", "attribute"],
  ["inserted", "inserted"],
  ["inserted_marker", "inserted"],
  ["deleted", "deleted"],
  ["deleted_marker", "deleted"],
  ["attribute", "meta"],
  ["attr_sigil", "meta"],
  ["decorator", "meta"],
  ["directive", "meta"],
  ["doctype", "meta"],
  ["tag", "meta"],
  ["doc_marker", "meta"],
  ["code_language", "meta"],
  ["prompt", "meta"],
  ["prompt_prefix", "meta"],
  ["changed", "meta"],
  ["changed_marker", "meta"],
  ["hash", "meta"],
  ["label", "meta"],
  ["heading", "heading"],
  ["heading_marker", "heading"],
  ["bold", "strong"],
  ["bold_open", "strong"],
  ["bold_close", "strong"],
  ["italic", "emphasis"],
  ["italic_open", "emphasis"],
  ["italic_close", "emphasis"],
]);

const grammarTokens = (
  text: string,
  { types, spans }: GrammarSpans
): ReadonlyArray<HighlightToken> => {
  const kinds = types.map((type) => GRAMMAR_TOKEN_KINDS.get(type) ?? "plain");
  const tokens: Array<HighlightToken> = [];
  let at = 0;

  const push = (kind: TokenKind, value: string) => {
    const last = tokens.at(-1);

    if (value === "") {
      return;
    }

    if (last?.kind === kind) {
      tokens[tokens.length - 1] = { kind, text: last.text + value };
    } else {
      tokens.push({ kind, text: value });
    }
  };

  for (let index = 0; index + 2 < spans.length; index += 3) {
    const start = spans[index + 1] ?? at;
    const end = Math.min(spans[index + 2] ?? at, text.length);

    if (start >= at && end > start) {
      push("plain", text.slice(at, start));
      push(kinds[spans[index] ?? 0] ?? "plain", text.slice(start, end));
      at = end;
    }
  }

  push("plain", text.slice(at));

  return tokens;
};

const grammarLines = (
  text: string,
  read: GrammarTokenizer,
  fallback: Language
): ReadonlyArray<HighlightLine> => {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;

  if (body.length > HIGHLIGHT_LIMIT_CHARS) {
    return plainLines(body);
  }

  return Option.match(read(body), {
    onNone: () => highlightNow(text, fallback),
    onSome: (spans) => splitLines(grammarTokens(body, spans)),
  });
};

export const highlightFence = (
  text: string,
  fence: string,
  settled: boolean
): ReadonlyArray<HighlightLine> => {
  const shown = settled ? grammarOf(fence) : Option.none();
  const read = Option.flatMap(shown, loadedGrammar);

  if (Option.isNone(shown) || Option.isNone(read)) {
    return highlight(text, languageOf(fence));
  }

  return highlightCache.get(`grammar:${shown.value}\u0000${text}`, () =>
    grammarLines(text, read.value, languageOf(fence))
  );
};
