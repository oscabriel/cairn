import type { ThreadId } from "@cairn/domain/Ids";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { Extension, HookApi } from "@earendil-works/pi-durable";
import {
  AgentDoc,
  defineExtension,
  GenerationTask,
  hook,
  ProviderDoc,
} from "@earendil-works/pi-durable";
import { Context, Effect, Option } from "effect";

import { durableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";

export const PROVIDER_PLACE_EXTENSION = "cairn.provider-place";

export interface ProviderPlace {
  readonly sessionId: string;
  readonly cwd: string;
  readonly threadId: Option.Option<ThreadId>;
}

export class ProviderPlaceHook extends Context.Reference<
  (place: ProviderPlace) => Effect.Effect<void>
>("cairn/harness/providers/ProviderPlace/ProviderPlaceHook", {
  defaultValue: () => () => Effect.void,
}) {}

const placeOf = async (
  api: HookApi,
  context: ChordContext
): Promise<Option.Option<ProviderPlace>> => {
  const agent = await api.snapshot(AgentDoc, api.conversationId, context);
  const provider = await api.snapshot(ProviderDoc, api.conversationId, context);

  if (agent?.cwd === undefined || agent.cwd === "" || provider === undefined) {
    return Option.none();
  }

  const binding = await readThreadBinding(api, api.conversationId, context);

  return Option.some({
    sessionId: provider.sessionId,
    cwd: agent.cwd,
    threadId: binding.threadId,
  });
};

export const providerPlaceExtension: Effect.Effect<Extension> = Effect.gen(
  function* () {
    const announce = yield* ProviderPlaceHook;
    const runner = yield* durableRunner;

    return defineExtension({
      name: PROVIDER_PLACE_EXTENSION,
      hooks: [
        hook(GenerationTask, {
          beforeRequest: async (_request, api, context) => {
            const place = await placeOf(api, context);

            if (Option.isSome(place)) {
              await runner.run(announce(place.value), context);
            }
          },
        }),
      ],
    });
  }
);
