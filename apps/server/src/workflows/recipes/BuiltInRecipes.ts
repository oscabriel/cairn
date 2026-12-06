import { readFileSync } from "node:fs";

import { Option } from "effect";

const recipeFile = (file: string): string =>
  readFileSync(new URL(file, import.meta.url), "utf-8");

export const BUILT_IN_RECIPES: ReadonlyMap<string, string> = new Map([
  ["council", recipeFile("council.workflow")],
]);

const REFERENCE =
  /^export\s+const\s+meta\s*=\s*\{\s*name\s*:\s*(?<quote>["'])(?<name>[a-z0-9]+(?:-[a-z0-9]+)*)\k<quote>\s*,?\s*\}\s*;?$/u;

export const recipeReferenceOf = (source: string): Option.Option<string> =>
  Option.fromUndefinedOr(REFERENCE.exec(source.trim())?.groups?.name);

export const recipeReference = (name: string): string =>
  `export const meta = { name: "${name}" };`;
