import type { ThinkingLevel } from "@cairn/protocol/Models";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { Context, Effect, FiberSet, Layer, Option } from "effect";
import { Type } from "typebox";

import type { CairnExtension } from "../brain/Extensions.ts";
import { ModelSpecs, modelsText } from "./ModelSpecs.ts";
import type { ModelsCaller } from "./ModelSpecs.ts";

export const MODELS_EXTENSION = "cairn.models";

export const MODELS_TOOL = "models";

const MAX_SEARCH = 200;

export class ModelsTool extends Context.Service<
  ModelsTool,
  {
    readonly extension: CairnExtension;
  }
>()("cairn/server/models/ModelsExtension/ModelsTool") {
  static readonly layerAt = (order: number) =>
    Layer.effect(
      ModelsTool,
      Effect.gen(function* () {
        const specs = yield* ModelSpecs;
        const run = yield* FiberSet.makeRuntimePromise();

        const answer = Effect.fn("ModelsTool.answer")(
          function* (caller: ModelsCaller, search: Option.Option<string>) {
            const listing = yield* specs.list(caller, search);

            return {
              output: [{ type: "text" as const, text: modelsText(listing) }],
            };
          },
          Effect.catchTag("ModelSpecsUnavailable", (failure) =>
            Effect.succeed({
              output: [
                {
                  type: "text" as const,
                  text: `The model catalog could not be read: ${failure.message}`,
                },
              ],
              isError: true,
            })
          )
        );

        const tool = defineTool({
          name: MODELS_TOOL,
          description:
            "Lists the model you run on and, per provider, the models a child (a subagent, a workflow node, a goal's model judge) can run on now, with their thinking levels and list prices. Short by default; pass search (words of a provider, model id or name) for the rest. A child that names no model runs on yours; name another only when the user asks for it.",
          parameters: Type.Object({
            search: Type.Optional(
              Type.String({
                maxLength: MAX_SEARCH,
                description:
                  "Words to match provider ids, model ids and names; replaces the short list.",
              })
            ),
          }),
          replay: "safe",
          execute: async (args, api, context) => {
            const agent = await api.agent(context);

            const caller: ModelsCaller = {
              model: Option.map(
                Option.fromUndefinedOr(agent.model),
                (model) => ({
                  provider: model.provider,
                  modelId: model.modelId,
                })
              ),
              thinkingLevel: Option.fromUndefinedOr<ThinkingLevel>(
                agent.thinkingLevel
              ),
            };

            const search = Option.filter(
              Option.map(Option.fromUndefinedOr(args.search), (text) =>
                text.trim()
              ),
              (text) => text !== ""
            );

            return await run(answer(caller, search), {
              signal: context.abortSignal,
            });
          },
        });

        return ModelsTool.of({
          extension: {
            order,
            extension: defineExtension({
              name: MODELS_EXTENSION,
              tools: [tool],
            }),
          },
        });
      })
    );
}
