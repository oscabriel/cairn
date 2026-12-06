import path from "node:path";

import { DisplayText } from "@cairn/protocol/Ids";
import type { RecipeList, RecipeSummary } from "@cairn/protocol/Workflows";
import { Context, Effect, FileSystem, Layer, Option, Schema } from "effect";

import { parseWorkflowScript } from "../WorkflowScript.ts";
import type { WorkflowMeta } from "../WorkflowScript.ts";
import { BUILT_IN_RECIPES } from "./BuiltInRecipes.ts";

export const PROJECT_RECIPES_DIR = ".cairn/workflows";

export const PROJECT_RECIPE_EXTENSION = ".js";

export const MAX_PROJECT_RECIPES = 100;

const MAX_RECIPE_BYTES = 256 * 1024;

const isDisplayText = Schema.is(DisplayText);

const summaryOf = (
  meta: WorkflowMeta,
  source: RecipeSummary["source"],
  file: Option.Option<string>
): RecipeSummary => ({
  name: meta.name,
  description: meta.description,
  whenToUse: Option.filter(meta.whenToUse, isDisplayText),
  source,
  path: file,
  phases: meta.phases.map((phase) => ({
    title: phase.title,
    detail: Option.fromNullOr(phase.detail),
  })),
});

const builtInSummaries = Effect.forEach(
  [...BUILT_IN_RECIPES.values()],
  (source) =>
    Effect.map(parseWorkflowScript(source), (script) =>
      summaryOf(script.meta, "built-in", Option.none())
    )
);

export class Recipes extends Context.Service<
  Recipes,
  {
    list(root: Option.Option<string>): Effect.Effect<RecipeList>;
    source(root: string, name: string): Effect.Effect<Option.Option<string>>;
  }
>()("cairn/server/workflows/recipes/Recipes") {
  static readonly make = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    const builtIn = yield* Effect.orDie(builtInSummaries);
    const builtInNames = new Set(builtIn.map((recipe) => recipe.name));

    const projectRecipe = Effect.fnUntraced(function* (
      file: string,
      relative: string
    ) {
      const info = yield* fs.stat(file);

      if (info.type !== "File" || Number(info.size) > MAX_RECIPE_BYTES) {
        yield* Effect.logWarning("project recipe left out").pipe(
          Effect.annotateLogs({
            event: "recipe_left_out",
            file,
            why: "not a file, or larger than 256 KiB",
          })
        );

        return Option.none<RecipeSummary>();
      }

      const parsed = yield* parseWorkflowScript(
        yield* fs.readFileString(file)
      ).pipe(Effect.option);

      const summary = Option.map(parsed, (script) =>
        summaryOf(script.meta, "project", Option.some(relative))
      );

      if (Option.isNone(summary)) {
        yield* Effect.logWarning("project recipe left out").pipe(
          Effect.annotateLogs({
            event: "recipe_left_out",
            file,
            why: "not a workflow script",
          })
        );
      } else if (builtInNames.has(summary.value.name)) {
        yield* Effect.logWarning("project recipe left out").pipe(
          Effect.annotateLogs({
            event: "recipe_left_out",
            file,
            why: `takes the built-in recipe name ${summary.value.name}`,
          })
        );

        return Option.none<RecipeSummary>();
      }

      return summary;
    });

    const projectRecipes = Effect.fn("Recipes.projectRecipes")(function* (
      root: string
    ) {
      const dir = path.join(root, PROJECT_RECIPES_DIR);

      const names = yield* fs
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

      const files = names
        .filter((name) => name.endsWith(PROJECT_RECIPE_EXTENSION))
        .toSorted()
        .slice(0, MAX_PROJECT_RECIPES);

      const found = yield* Effect.forEach(files, (name) =>
        projectRecipe(
          path.join(dir, name),
          path.posix.join(PROJECT_RECIPES_DIR, name)
        ).pipe(
          Effect.catchTag("PlatformError", (failure) =>
            Effect.as(
              Effect.logWarning("project recipe left out").pipe(
                Effect.annotateLogs({
                  event: "recipe_left_out",
                  file: name,
                  why: failure.message,
                })
              ),
              Option.none<RecipeSummary>()
            )
          )
        )
      );

      const seen = new Set<string>();

      return found
        .flatMap((summary) => Option.toArray(summary))
        .filter((summary) => {
          const fresh = !seen.has(summary.name);

          seen.add(summary.name);

          return fresh;
        })
        .toSorted((a, b) => a.name.localeCompare(b.name));
    });

    const list = Effect.fn("Recipes.list")(function* (
      root: Option.Option<string>
    ) {
      const project = Option.isSome(root)
        ? yield* projectRecipes(root.value)
        : [];

      return {
        recipes: [
          ...builtIn.toSorted((a, b) => a.name.localeCompare(b.name)),
          ...project,
        ],
      } satisfies RecipeList;
    });

    const source = Effect.fn("Recipes.source")(function* (
      root: string,
      name: string
    ) {
      const listed = (yield* projectRecipes(root)).find(
        (recipe) => recipe.name === name
      );

      const file = Option.flatMap(
        Option.fromUndefinedOr(listed),
        (recipe) => recipe.path
      );

      if (Option.isNone(file)) {
        return Option.none<string>();
      }

      return yield* fs
        .readFileString(path.join(root, file.value))
        .pipe(Effect.option);
    });

    return Recipes.of({ list, source });
  });

  static readonly layer = Layer.effect(Recipes, Recipes.make);
}
