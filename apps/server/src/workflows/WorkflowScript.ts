import { createHash } from "node:crypto";

import { DisplayText } from "@cairn/protocol/Ids";
import type { WorkflowPhase } from "@cairn/protocol/Policy";
import {
  CodemodeSourceError,
  parseCodemodeSource,
} from "@earendil-works/pi-codemode";
import { Effect, Option, Schema } from "effect";

import {
  BUILT_IN_RECIPES,
  recipeReferenceOf,
} from "./recipes/BuiltInRecipes.ts";

export const RefusalReason = Schema.Literals([
  "not_a_workflow",
  "source_unreadable",
  "sets_timeout",
  "meta_not_literal",
  "meta_invalid",
  "export_outside_meta",
  "import_statement",
  "reserved_name",
  "args_invalid",
  "script_failed",
  "dry_run_timeout",
  "agent_options_invalid",
  "too_many_items",
  "no_nodes",
  "unknown_recipe",
]);

export type RefusalReason = typeof RefusalReason.Type;

export class WorkflowRefusal extends Schema.TaggedError<WorkflowRefusal>()(
  "WorkflowRefusal",
  {
    message: Schema.String,
    reason: RefusalReason,
  }
) {}

export const PRELUDE_NAMES: ReadonlyArray<string> = [
  "agent",
  "parallel",
  "pipeline",
  "phase",
  "log",
  "budget",
  "args",
  "verify",
  "approve",
  "WORKFLOW",
  "SAMPLE",
];

export const PRELUDE_PREFIX = "__cairn";

const NAME_MAX = 64;

const PhaseLiteral = Schema.Struct({
  title: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  detail: Schema.optionalKey(DisplayText),
});

const MetaLiteral = Schema.Struct({
  name: Schema.String.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u),
    Schema.isMaxLength(NAME_MAX)
  ),
  description: Schema.Trimmed.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4096)
  ),
  whenToUse: Schema.optionalKey(DisplayText),
  phases: Schema.optionalKey(Schema.Array(PhaseLiteral)),
});

const decodeMeta = Schema.decodeUnknownEffect(MetaLiteral, {
  onExcessProperty: "error",
  errors: "all",
});

export interface WorkflowMeta {
  readonly name: string;
  readonly description: string;
  readonly whenToUse: Option.Option<string>;
  readonly phases: ReadonlyArray<WorkflowPhase>;
}

export interface WorkflowScript {
  readonly source: string;
  readonly hash: string;
  readonly meta: WorkflowMeta;
  readonly exportAt: number;
  readonly metaEnd: number;
}

export const scriptHash = (source: string) =>
  `sha256-${createHash("sha256").update(source, "utf-8").digest("hex")}`;

const IDENT_START = /[A-Za-z_$\u0080-￿]/u;

const IDENT_PART = /[\w$\u0080-￿]/u;

const REGEX_AFTER_WORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

interface Token {
  readonly kind: "word" | "punct" | "literal";
  readonly text: string;
  readonly start: number;
  readonly depth: number;
  readonly closesHead?: boolean;
  readonly closesBlock?: boolean;
}

const BLOCK_AFTER_WORDS = new Set(["else", "try", "finally", "do"]);

const HEAD_WORDS = new Set(["if", "while", "for", "with"]);

class SourceProblemError extends globalThis.Error {
  readonly offset: number;
  readonly problem: string;

  constructor(offset: number, problem: string) {
    super(problem);
    this.name = "SourceProblemError";
    this.offset = offset;
    this.problem = problem;
  }
}

const lineOf = (text: string, offset: number) => {
  let line = 1;

  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === "\n") {
      line += 1;
    }
  }

  return line;
};

const skipTrivia = (text: string, from: number): number => {
  let at = from;

  while (at < text.length) {
    const char = text[at];

    if (
      char === " " ||
      char === "\t" ||
      char === "\n" ||
      char === "\r" ||
      char === "﻿"
    ) {
      at += 1;
    } else if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at);

      at = end === -1 ? text.length : end;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);

      if (end === -1) {
        throw new SourceProblemError(at, "a block comment is never closed");
      }

      at = end + 2;
    } else {
      return at;
    }
  }

  return at;
};

const restOfLineIsBlank = (text: string, from: number) => {
  let at = from;

  while (at < text.length) {
    const char = text[at];

    if (char === " " || char === "\t" || char === "\r") {
      at += 1;
    } else if (char === "\n" || text.startsWith("//", at)) {
      return true;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      const comment = end === -1 ? text.slice(at) : text.slice(at, end);

      if (comment.includes("\n")) {
        return true;
      }

      at = end === -1 ? text.length : end + 2;
    } else {
      return false;
    }
  }

  return true;
};

const skipString = (text: string, from: number): number => {
  const quote = text[from];
  let at = from + 1;

  while (at < text.length) {
    const char = text[at];

    if (char === "\\") {
      at += 2;
    } else if (char === quote) {
      return at + 1;
    } else if (char === "\n") {
      break;
    } else {
      at += 1;
    }
  }

  throw new SourceProblemError(from, "a string is never closed");
};

const skipRegex = (text: string, from: number): number => {
  let at = from + 1;
  let inClass = false;

  while (at < text.length) {
    const char = text[at];

    if (char === "\\") {
      at += 2;
    } else if (char === "\n") {
      break;
    } else if (inClass) {
      inClass = char !== "]";
      at += 1;
    } else if (char === "[") {
      inClass = true;
      at += 1;
    } else if (char === "/") {
      at += 1;

      while (at < text.length && IDENT_PART.test(text.charAt(at))) {
        at += 1;
      }

      return at;
    } else {
      at += 1;
    }
  }

  throw new SourceProblemError(from, "a regular expression is never closed");
};

const tokenize = (text: string, from: number): ReadonlyArray<Token> => {
  const tokens: Array<Token> = [];
  const templates: Array<number> = [];
  let depth = 0;
  let at = from;

  const templateText = () => {
    const opened = at;

    while (at < text.length) {
      const char = text[at];

      if (char === "\\") {
        at += 2;
      } else if (char === "`") {
        at += 1;

        return;
      } else if (text.startsWith("${", at)) {
        at += 2;
        templates.push(depth);
        depth += 1;

        return;
      } else {
        at += 1;
      }
    }

    throw new SourceProblemError(opened, "a template literal is never closed");
  };

  const parens: Array<boolean> = [];

  const endsInPostfix = () => {
    const [operand, first, second] = tokens.slice(-3);

    return (
      operand !== undefined &&
      first !== undefined &&
      second !== undefined &&
      first.kind === "punct" &&
      second.kind === "punct" &&
      (first.text === "+" || first.text === "-") &&
      second.text === first.text &&
      second.start === first.start + 1 &&
      (operand.kind === "literal" ||
        (operand.kind === "word" && !REGEX_AFTER_WORDS.has(operand.text)) ||
        operand.text === ")" ||
        operand.text === "]")
    );
  };

  const braces: Array<boolean> = [];

  const opensBlock = () => {
    const [arrowHead, before] = tokens.slice(-2);

    if (before === undefined) {
      return true;
    }

    if (before.kind === "word") {
      return BLOCK_AFTER_WORDS.has(before.text);
    }

    if (before.kind !== "punct") {
      return false;
    }

    if (before.text === ">") {
      return arrowHead?.text === "=" && arrowHead.start === before.start - 1;
    }

    return [")", ";", "{", "}"].includes(before.text);
  };

  const punct = (char: string, start: number) => {
    if (char === "(") {
      const before = tokens.at(-1);

      parens.push(before?.kind === "word" && HEAD_WORDS.has(before.text));
    }

    tokens.push(
      char === ")"
        ? {
            kind: "punct",
            text: char,
            start,
            depth,
            closesHead: parens.pop() === true,
          }
        : { kind: "punct", text: char, start, depth }
    );
  };

  const regexAllowed = () => {
    const last = tokens.at(-1);

    if (last === undefined) {
      return true;
    }

    if (last.kind === "word") {
      const [spread, dot] = tokens.slice(-3, -1);

      const isProperty =
        dot?.kind === "punct" &&
        dot.text === "." &&
        !(spread?.kind === "punct" && spread.text === ".");

      return !isProperty && REGEX_AFTER_WORDS.has(last.text);
    }

    if (last.closesHead === true || last.closesBlock === true) {
      return true;
    }

    return (
      last.kind === "punct" &&
      last.text !== ")" &&
      last.text !== "]" &&
      last.text !== "}" &&
      !endsInPostfix()
    );
  };

  for (;;) {
    at = skipTrivia(text, at);

    if (at >= text.length) {
      break;
    }

    const start = at;
    const char = text.charAt(at);

    if (char === '"' || char === "'") {
      at = skipString(text, at);
      tokens.push({ kind: "literal", text: "string", start, depth });
    } else if (char === "`") {
      at += 1;
      templateText();
      tokens.push({ kind: "literal", text: "template", start, depth });
    } else if (char === "/" && regexAllowed()) {
      at = skipRegex(text, at);
      tokens.push({ kind: "literal", text: "regex", start, depth });
    } else if (IDENT_START.test(char)) {
      at += 1;

      while (at < text.length && IDENT_PART.test(text.charAt(at))) {
        at += 1;
      }

      tokens.push({ kind: "word", text: text.slice(start, at), start, depth });
    } else if (
      /\d/u.test(char) ||
      (char === "." && /\d/u.test(text.charAt(at + 1)))
    ) {
      at += 1;

      while (at < text.length && /[\w.]/u.test(text.charAt(at))) {
        at += 1;
      }

      tokens.push({ kind: "literal", text: "number", start, depth });
    } else if (char === "{") {
      braces.push(opensBlock());
      tokens.push({ kind: "punct", text: char, start, depth });
      depth += 1;
      at += 1;
    } else if (char === "}") {
      at += 1;

      if (templates.length > 0 && templates.at(-1) === depth - 1) {
        templates.pop();
        depth -= 1;
        templateText();
        tokens.push({ kind: "literal", text: "template", start, depth });
      } else {
        depth -= 1;
        tokens.push({
          kind: "punct",
          text: char,
          start,
          depth,
          closesBlock: braces.pop() === true,
        });
      }
    } else {
      punct(char, start);
      at += 1;
    }
  }

  return tokens;
};

const ESCAPES = new Map([
  ["n", "\n"],
  ["t", "\t"],
  ["r", "\r"],
  ["b", "\b"],
  ["f", "\f"],
  ["v", "\v"],
  ["0", "\0"],
]);

class LiteralReader {
  readonly text: string;
  at: number;

  constructor(text: string, from: number) {
    this.text = text;
    this.at = from;
  }

  fail(problem: string, offset: number = this.at): never {
    throw new SourceProblemError(
      offset,
      skipTrivia(this.text, offset) >= this.text.length
        ? "the meta object ends early"
        : problem
    );
  }

  value(): Schema.Json {
    this.at = skipTrivia(this.text, this.at);
    const char = this.text.charAt(this.at);

    if (char === "{") {
      return this.object();
    }

    if (char === "[") {
      return this.array();
    }

    if (char === '"' || char === "'" || char === "`") {
      return this.string();
    }

    if (this.text.startsWith("...", this.at)) {
      return this.fail(
        "a spread (`...`) is not a literal; write the values out"
      );
    }

    if (char === "-" || char === "+" || /[\d.]/u.test(char)) {
      return this.number();
    }

    if (IDENT_START.test(char)) {
      const word = this.word();

      if (word === "true") {
        return true;
      }

      if (word === "false") {
        return false;
      }

      if (word === "null") {
        return null;
      }

      return this.fail(
        `\`${word}\` is a name, not a literal; meta may hold only strings, numbers, booleans, null, arrays and objects written out`,
        this.at - word.length
      );
    }

    return this.fail(
      char === ""
        ? "the meta object ends early"
        : `\`${char}\` cannot start a literal value`
    );
  }

  word() {
    const start = this.at;

    while (
      this.at < this.text.length &&
      IDENT_PART.test(this.text.charAt(this.at))
    ) {
      this.at += 1;
    }

    return this.text.slice(start, this.at);
  }

  expect(char: string, problem: string) {
    this.at = skipTrivia(this.text, this.at);

    if (this.text.charAt(this.at) !== char) {
      this.fail(problem);
    }

    this.at += 1;
  }

  object(): Schema.Json {
    const result: Record<string, Schema.Json> = {};

    this.at += 1;

    for (;;) {
      this.at = skipTrivia(this.text, this.at);
      const char = this.text.charAt(this.at);

      if (char === "}") {
        this.at += 1;

        return result;
      }

      const keyAt = this.at;
      let key: string;

      if (char === '"' || char === "'") {
        key = this.string();
      } else if (char === "`") {
        return this.fail(
          "a template literal cannot be a key; use a plain string"
        );
      } else if (char === "[") {
        return this.fail(
          "a computed key (`[...]`) is not a literal; write the key out"
        );
      } else if (char === ".") {
        return this.fail(
          "a spread (`...`) is not a literal; write the properties out"
        );
      } else if (IDENT_START.test(char)) {
        key = this.word();
      } else if (/\d/u.test(char)) {
        key = String(this.number());
      } else {
        return this.fail(
          char === ""
            ? "the meta object ends early"
            : `\`${char}\` cannot start a key`
        );
      }

      if (key === "__proto__" || Object.hasOwn(result, key)) {
        return this.fail(
          `the key \`${key}\` is not allowed or appears twice`,
          keyAt
        );
      }

      this.at = skipTrivia(this.text, this.at);

      if (this.text.charAt(this.at) !== ":") {
        return this.fail(
          `\`${key}\` needs \`: value\`; shorthand properties and methods are not literals`,
          keyAt
        );
      }

      this.at += 1;
      result[key] = this.value();
      this.at = skipTrivia(this.text, this.at);

      if (this.text.charAt(this.at) === ",") {
        this.at += 1;
      } else if (this.text.charAt(this.at) !== "}") {
        return this.fail("expected `,` or `}` after a property");
      }
    }
  }

  array(): Schema.Json {
    const result: Array<Schema.Json> = [];

    this.at += 1;

    for (;;) {
      this.at = skipTrivia(this.text, this.at);
      const char = this.text.charAt(this.at);

      if (char === "]") {
        this.at += 1;

        return result;
      }

      if (char === ",") {
        return this.fail(
          "an array hole is not a literal value; remove the extra `,`"
        );
      }

      result.push(this.value());
      this.at = skipTrivia(this.text, this.at);

      if (this.text.charAt(this.at) === ",") {
        this.at += 1;
      } else if (this.text.charAt(this.at) !== "]") {
        return this.fail("expected `,` or `]` after an element");
      }
    }
  }

  number(): number {
    const start = this.at;
    const sign = this.text.charAt(this.at);

    if (sign === "-" || sign === "+") {
      this.at += 1;
    }

    const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/u.exec(
      this.text.slice(this.at)
    );

    if (
      match === null ||
      IDENT_PART.test(this.text.charAt(this.at + match[0].length))
    ) {
      return this.fail("only decimal numbers are literals here", start);
    }

    this.at += match[0].length;

    return Number(this.text.slice(start, this.at));
  }

  string(): string {
    const start = this.at;
    const quote = this.text.charAt(this.at);
    let result = "";

    this.at += 1;

    while (this.at < this.text.length) {
      const char = this.text.charAt(this.at);

      if (char === quote) {
        this.at += 1;

        return result;
      }

      if (quote === "`" && this.text.startsWith("${", this.at)) {
        return this.fail(
          "a template literal with interpolation is not a literal; write the text out"
        );
      }

      if (char === "\n" && quote !== "`") {
        break;
      }

      if (char === "\\") {
        result += this.escape();
      } else {
        result += char;
        this.at += 1;
      }
    }

    return this.fail("a string is never closed", start);
  }

  escape(): string {
    const next = this.text.charAt(this.at + 1);

    this.at += 2;

    if (next === "\n") {
      return "";
    }

    if (next === "\r") {
      if (this.text.charAt(this.at) === "\n") {
        this.at += 1;
      }

      return "";
    }

    if (next === "x") {
      return this.codePoint(/^[\da-fA-F]{2}/u);
    }

    if (next === "u") {
      if (this.text.charAt(this.at) === "{") {
        const close = this.text.indexOf("}", this.at);
        const hex = close === -1 ? "" : this.text.slice(this.at + 1, close);

        if (
          !/^[\da-fA-F]{1,6}$/u.test(hex) ||
          Number.parseInt(hex, 16) > 0x10_ff_ff
        ) {
          return this.fail("a `\\u{...}` escape is malformed");
        }

        this.at = close + 1;

        return String.fromCodePoint(Number.parseInt(hex, 16));
      }

      return this.codePoint(/^[\da-fA-F]{4}/u);
    }

    return ESCAPES.get(next) ?? next;
  }

  codePoint(pattern: RegExp): string {
    const match = pattern.exec(this.text.slice(this.at));

    if (match === null) {
      return this.fail("a hexadecimal escape is malformed");
    }

    this.at += match[0].length;

    return String.fromCodePoint(Number.parseInt(match[0], 16));
  }
}

const CONTINUES_EXPRESSION = new Set([
  "(",
  "[",
  ".",
  "`",
  "+",
  "-",
  "*",
  "/",
  "%",
  ",",
  "?",
  "=",
  "<",
  ">",
  "&",
  "|",
  "^",
  "!",
]);

const META_OPENING = /^export\s+const\s+meta\s*=/u;

interface MetaStatement {
  readonly exportAt: number;
  readonly literal: Schema.Json;
  readonly end: number;
}

const readMetaStatement = (code: string): MetaStatement | null => {
  const exportAt = skipTrivia(code, 0);
  const opening = META_OPENING.exec(code.slice(exportAt));

  if (opening === null) {
    return null;
  }

  const reader = new LiteralReader(code, exportAt + opening[0].length);
  const valueAt = skipTrivia(code, reader.at);

  if (code.charAt(valueAt) !== "{") {
    return reader.fail(
      "`meta` must be an object literal: `export const meta = { name, description, phases }`",
      valueAt
    );
  }

  const literal = reader.value();
  const afterValue = reader.at;
  const next = skipTrivia(code, afterValue);

  if (code.charAt(next) === ";") {
    return { exportAt, literal, end: next + 1 };
  }

  if (
    next < code.length &&
    (!restOfLineIsBlank(code, afterValue) ||
      CONTINUES_EXPRESSION.has(code.charAt(next)))
  ) {
    return reader.fail(
      "the meta object must end its statement; put a `;` after its closing `}`",
      next
    );
  }

  return { exportAt, literal, end: afterValue };
};

const OPENERS = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);

const isCloser = (text: string) => text === ")" || text === "]" || text === "}";

const isPunct = (token: Token | undefined, text: string) =>
  token?.kind === "punct" && token.text === text;

const startsLine = (
  code: string,
  tokens: ReadonlyArray<Token>,
  index: number
) => {
  const before = tokens[index - 1];
  const token = tokens[index];

  return (
    before !== undefined &&
    token !== undefined &&
    code.slice(before.start, token.start).includes("\n")
  );
};

const endsExpression = (token: Token | undefined) =>
  token !== undefined &&
  (token.kind === "literal" ||
    (token.kind === "word" && !REGEX_AFTER_WORDS.has(token.text)) ||
    token.text === ")" ||
    token.text === "]" ||
    token.text === "}");

class DeclarationReader {
  readonly code: string;
  readonly tokens: ReadonlyArray<Token>;
  at: number;
  readonly names: Array<Token> = [];

  constructor(code: string, tokens: ReadonlyArray<Token>, from: number) {
    this.code = code;
    this.tokens = tokens;
    this.at = from;
  }

  read(): ReadonlyArray<Token> {
    for (;;) {
      this.pattern();

      if (isPunct(this.tokens[this.at], "=")) {
        this.at += 1;
        this.expression(new Set([","]), true);
      }

      if (!isPunct(this.tokens[this.at], ",")) {
        return this.names;
      }

      this.at += 1;
    }
  }

  pattern() {
    const token = this.tokens[this.at];

    if (token === undefined) {
      return;
    }

    if (token.kind === "word") {
      this.names.push(token);
      this.at += 1;
    } else if (isPunct(token, "[")) {
      this.at += 1;
      this.elements("]", () => {
        this.pattern();
      });
    } else if (isPunct(token, "{")) {
      this.at += 1;
      this.elements("}", () => {
        this.property();
      });
    }
  }

  elements(close: string, element: () => void) {
    while (this.at < this.tokens.length) {
      const token = this.tokens[this.at];

      if (isPunct(token, close)) {
        this.at += 1;

        return;
      }

      if (isPunct(token, ",")) {
        this.at += 1;
      } else {
        while (isPunct(this.tokens[this.at], ".")) {
          this.at += 1;
        }

        const before = this.at;

        element();

        if (isPunct(this.tokens[this.at], "=")) {
          this.at += 1;
          this.expression(new Set([",", close]), false);
        } else if (this.at === before) {
          this.at += 1;
        }
      }
    }
  }

  property() {
    const token = this.tokens[this.at];

    if (isPunct(token, "[")) {
      this.at += 1;
      this.expression(new Set(["]"]), false);
      this.at += 1;
    } else if (
      token?.kind === "word" &&
      !isPunct(this.tokens[this.at + 1], ":")
    ) {
      this.names.push(token);
      this.at += 1;

      return;
    } else {
      this.at += 1;
    }

    if (isPunct(this.tokens[this.at], ":")) {
      this.at += 1;
      this.pattern();
    }
  }

  expression(stops: ReadonlySet<string>, statement: boolean) {
    const open: Array<string> = [];

    while (this.at < this.tokens.length) {
      const token = this.tokens[this.at];

      if (token === undefined) {
        return;
      }

      if (open.length === 0) {
        if (
          token.kind === "punct" &&
          (stops.has(token.text) || token.text === ";" || isCloser(token.text))
        ) {
          return;
        }

        if (
          statement &&
          startsLine(this.code, this.tokens, this.at) &&
          endsExpression(this.tokens[this.at - 1]) &&
          !CONTINUES_EXPRESSION.has(token.text.charAt(0))
        ) {
          return;
        }
      }

      const closer =
        token.kind === "punct" ? OPENERS.get(token.text) : undefined;

      if (closer !== undefined) {
        open.push(closer);
      } else if (token.kind === "punct" && token.text === open.at(-1)) {
        open.pop();
      }

      this.at += 1;
    }
  }
}

const declaredNames = (
  code: string,
  tokens: ReadonlyArray<Token>,
  index: number
): ReadonlyArray<Token> => {
  const keyword = tokens[index];
  let next = index + 1;

  if (keyword?.text === "function" && isPunct(tokens[next], "*")) {
    next += 1;
  }

  const name = tokens[next];

  if (keyword?.text === "function" || keyword?.text === "class") {
    return name?.kind === "word" ? [name] : [];
  }

  return new DeclarationReader(code, tokens, next).read();
};

const bodyProblem = (
  code: string,
  from: number
): {
  readonly reason: RefusalReason;
  readonly offset: number;
  readonly problem: string;
} | null => {
  const tokens = tokenize(code, from);
  const reserved = new Set(PRELUDE_NAMES);

  for (const [index, token] of tokens.entries()) {
    if (token.kind !== "word") {
      continue;
    }

    const before = tokens[index - 1];
    const after = tokens[index + 1];

    const isProperty =
      (before?.kind === "punct" && before.text === ".") ||
      (after?.kind === "punct" &&
        after.text === ":" &&
        before?.kind === "punct" &&
        (before.text === "{" || before.text === ","));

    if (isProperty) {
      continue;
    }

    if (token.text === "export") {
      return {
        reason: "export_outside_meta",
        offset: token.start,
        problem: "only `meta` may be exported; remove this `export`",
      };
    }

    if (token.text === "import") {
      return {
        reason: "import_statement",
        offset: token.start,
        problem:
          "workflow scripts cannot import modules; the prelude and `tools` are all there is",
      };
    }

    if (token.text.startsWith(PRELUDE_PREFIX)) {
      return {
        reason: "reserved_name",
        offset: token.start,
        problem: `names starting with \`${PRELUDE_PREFIX}\` belong to the prelude; rename \`${token.text}\``,
      };
    }

    const declares = ["const", "let", "var", "function", "class"].includes(
      token.text
    );

    const shadowed =
      declares && token.depth === 0
        ? declaredNames(code, tokens, index).find((name) =>
            reserved.has(name.text)
          )
        : undefined;

    if (shadowed !== undefined) {
      return {
        reason: "reserved_name",
        offset: shadowed.start,
        problem: `\`${shadowed.text}\` is defined by the workflow prelude; use another name`,
      };
    }
  }

  return null;
};

const refusal = (reason: RefusalReason, message: string) =>
  new WorkflowRefusal({ message, reason });

const refusalAt = (
  code: string,
  reason: RefusalReason,
  offset: number,
  problem: string
) =>
  refusal(reason, `Workflow script line ${lineOf(code, offset)}: ${problem}.`);

const metaFrom = (literal: Schema.Json) =>
  decodeMeta(literal).pipe(
    Effect.mapError((issue) =>
      refusal(
        "meta_invalid",
        `Workflow meta is not valid: ${issue.message}. It needs \`name\` (lowercase words joined by \`-\`), \`description\`, and optionally \`whenToUse\` and \`phases: [{ title, detail? }]\`; nothing else.`
      )
    ),
    Effect.map((meta): WorkflowMeta => ({
      name: meta.name,
      description: meta.description,
      whenToUse: Option.fromUndefinedOr(meta.whenToUse),
      phases: (meta.phases ?? []).map((phase) => ({
        title: phase.title,
        detail: phase.detail ?? null,
      })),
    }))
  );

export const isWorkflowSource = (source: string): boolean => {
  try {
    const { code } = parseCodemodeSource(source);

    return META_OPENING.test(code.slice(skipTrivia(code, 0)));
  } catch {
    return false;
  }
};

export const resolveRecipe = (
  source: string
): Effect.Effect<string, WorkflowRefusal> =>
  Option.match(recipeReferenceOf(source), {
    onNone: () => Effect.succeed(source),
    onSome: (name) =>
      Effect.fromOption(
        Option.fromUndefinedOr(BUILT_IN_RECIPES.get(name))
      ).pipe(
        Effect.mapError(() =>
          refusal(
            "unknown_recipe",
            `No built-in recipe is named \`${name}\`. Built-ins: ${[...BUILT_IN_RECIPES.keys()].map((known) => `\`${known}\``).join(", ")}. A project recipe launches by name through workflow_plan; otherwise write the whole script.`
          )
        )
      ),
  });

export const parseWorkflowScript = Effect.fn("WorkflowScript.parse")(function* (
  source: string
) {
  const split = yield* Effect.try({
    try: () => parseCodemodeSource(source),
    catch: (cause) =>
      refusal(
        "source_unreadable",
        `Workflow script cannot be read: ${cause instanceof CodemodeSourceError ? cause.message : String(cause)}.`
      ),
  });

  if (split.options.timeoutMs !== undefined) {
    return yield* refusal(
      "sets_timeout",
      "Workflow scripts run without a deadline, and a script that sets `timeout_ms` cannot resume after a restart. Remove the `// @options` timeout."
    );
  }

  const { code } = split;
  const shift = source.length - code.length;

  const statement = yield* Effect.try({
    try: () => readMetaStatement(code),
    catch: (cause) =>
      cause instanceof SourceProblemError
        ? refusalAt(code, "meta_not_literal", cause.offset, cause.problem)
        : refusal(
            "source_unreadable",
            `Workflow script cannot be read: ${String(cause)}.`
          ),
  });

  if (statement === null) {
    return yield* refusal(
      "not_a_workflow",
      "A workflow script starts with `export const meta = { name, description, phases }` as its first statement, before any other code."
    );
  }

  const problem = yield* Effect.try({
    try: () => bodyProblem(code, statement.end),
    catch: (cause) =>
      cause instanceof SourceProblemError
        ? refusalAt(code, "source_unreadable", cause.offset, cause.problem)
        : refusal(
            "source_unreadable",
            `Workflow script cannot be read: ${String(cause)}.`
          ),
  });

  if (problem !== null) {
    return yield* refusalAt(
      code,
      problem.reason,
      problem.offset,
      problem.problem
    );
  }

  const meta = yield* metaFrom(statement.literal);

  return {
    source,
    hash: scriptHash(source),
    meta,
    exportAt: statement.exportAt + shift,
    metaEnd: statement.end + shift,
  } satisfies WorkflowScript;
});
