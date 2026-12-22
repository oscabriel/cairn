import type { Model } from "@alchemy.run/domain";
import { className, consumerClass } from "@alchemy.run/domain/DurableObjects";
import { Array as Arr } from "effect";

export const unreadViewsOf = ({
  modelName,
  definitions,
}: Pick<Model.Any, "modelName" | "definitions">): ReadonlyArray<string> => {
  if ((definitions.rewrites ?? []).length > 0) {
    return [];
  }

  const read = new Set<unknown>(
    [
      ...definitions.views,
      ...definitions.policies,
      ...definitions.projections,
    ].flatMap(({ definition }) => Arr.ensure<unknown>(definition.from))
  );

  return definitions.views
    .filter((view) => !read.has(view))
    .map((view) =>
      className(modelName, consumerClass("view", view.viewName, 0))
    );
};
