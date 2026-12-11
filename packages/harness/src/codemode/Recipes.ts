import path from "node:path";

import { Effect, Option, Schema } from "effect";
import type { FileSystem } from "effect";

import { isWorkflowSource } from "./Prelude.ts";
import { COUNCIL_RECIPE } from "./recipes/CouncilRecipe.ts";
import { FAN_OUT_RECIPE } from "./recipes/FanOutRecipe.ts";

export const PROJECT_RECIPES_DIR = ".cairn/workflows";

export const PROJECT_RECIPE_EXTENSION = ".js";

export const MAX_PROJECT_RECIPES = 100;

export const MAX_RECIPE_CHARS = 65_536;

export const RecipeName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  Schema.isMaxLength(64)
).pipe(Schema.brand("RecipeName"));

export type RecipeName = typeof RecipeName.Type;

export const RecipeOrigin = Schema.Literals(["built-in", "project"]);

export type RecipeOrigin = typeof RecipeOrigin.Type;

export interface Recipe {
  readonly name: RecipeName;
  readonly origin: RecipeOrigin;
  readonly path: Option.Option<string>;
  readonly source: string;
}

export class RecipeNotFound extends Schema.TaggedError<RecipeNotFound>()(
  "RecipeNotFound",
  {
    recipe: RecipeName,
    looked: Schema.Array(Schema.String),
    message: Schema.String,
  }
) {}

const META_NAME =
  /^\s*export\s+const\s+meta\s*=\s*\{[^}]*?\bname\s*:\s*(?<quote>["'])(?<name>[^"'\n]+)\k<quote>/u;

const decodeRecipeName = Schema.decodeUnknownOption(RecipeName);

export const recipeNameOf = (source: string): Option.Option<RecipeName> =>
  Option.flatMap(
    Option.fromUndefinedOr(META_NAME.exec(source)?.groups?.name),
    decodeRecipeName
  );

const builtIn = (source: string): ReadonlyArray<Recipe> =>
  Option.toArray(
    Option.map(recipeNameOf(source), (name) => ({
      name,
      origin: "built-in" as const,
      path: Option.none(),
      source,
    }))
  );

export const BUILT_IN_RECIPES: ReadonlyArray<Recipe> = [
  COUNCIL_RECIPE,
  FAN_OUT_RECIPE,
].flatMap(builtIn);

const builtInLook = `the built-in recipes (${BUILT_IN_RECIPES.map((recipe) => recipe.name).join(", ")})`;

const leftOut = (file: string, why: string) =>
  Effect.logWarning("project recipe left out").pipe(
    Effect.annotateLogs({ event: "recipe_left_out", file, why }),
    Effect.as(Option.none<string>())
  );

const readRecipeFile = Effect.fnUntraced(function* (
  files: FileSystem.FileSystem,
  file: string
) {
  const source = yield* files.readFileString(file).pipe(
    Effect.asSome,
    Effect.catchTag("PlatformError", (failure) =>
      leftOut(file, failure.message)
    )
  );

  if (Option.isNone(source)) {
    return source;
  }

  if (source.value.length > MAX_RECIPE_CHARS) {
    return yield* leftOut(file, "longer than a workflow script may be");
  }

  return isWorkflowSource(source.value)
    ? source
    : yield* leftOut(file, "not a workflow script");
});

const notFound = (name: RecipeName, looked: ReadonlyArray<string>) =>
  new RecipeNotFound({
    recipe: name,
    looked,
    message: `No recipe is named ${name}. Cairn looked in ${looked.join(" and in ")} for a script whose meta.name is ${name}. Name one of those, or write the script yourself.`,
  });

export const resolveRecipe = Effect.fn("Recipes.resolve")(function* (
  files: FileSystem.FileSystem,
  folder: Option.Option<string>,
  name: RecipeName
) {
  const found = BUILT_IN_RECIPES.find((recipe) => recipe.name === name);

  if (found !== undefined) {
    return found;
  }

  if (Option.isNone(folder)) {
    return yield* notFound(name, [builtInLook]);
  }

  const dir = path.join(folder.value, PROJECT_RECIPES_DIR);
  const entries = yield* files
    .readDirectory(dir)
    .pipe(
      Effect.catchTag("PlatformError", () =>
        Effect.succeed<ReadonlyArray<string>>([])
      )
    );
  const candidates = entries
    .filter((entry) => entry.endsWith(PROJECT_RECIPE_EXTENSION))
    .toSorted()
    .slice(0, MAX_PROJECT_RECIPES);

  for (const entry of candidates) {
    const file = path.join(dir, entry);
    const source = yield* readRecipeFile(files, file);

    if (
      Option.isSome(source) &&
      Option.contains(recipeNameOf(source.value), name)
    ) {
      return {
        name,
        origin: "project" as const,
        path: Option.some(file),
        source: source.value,
      } satisfies Recipe;
    }
  }

  return yield* notFound(name, [builtInLook, `${dir}${path.sep}`]);
});
