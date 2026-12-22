import type { Context } from "@earendil-works/pi-roam/v1";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  defineExtension,
  GenerationTask,
  hook,
} from "@earendil-works/pi-roam/v1/worker";
import type { Holding } from "@earendil-works/pi-roam/v1/worker/harness";
import {
  HarnessPlugins,
  HeldThings,
  SessionHarness,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { Option } from "effect";

import { openWorkerBridge } from "./bridge-worker.ts";
import { placeAnswer, readQuestion } from "./bridge/ClaudePlace.ts";
import { CLAUDE_PROVIDER, ClaudeProviderKind } from "./contract.ts";
import { claudePlugin } from "./plugin.ts";

const onThisDevice = (
  held: Holding | null | undefined,
  machine: string
): boolean =>
  [...(held?.things.values() ?? [])].some((things) =>
    things.some(
      ({ thing, kind }) => thing === machine && kind === ThisDevice.name
    )
  );

export default defineFacet((host, self) => {
  thingHarness(self, ClaudeProviderKind);

  contribute(host, claudePlugin.id("bridge"), (part) => {
    const harness = part.registry(SessionHarness);
    const held = part.registry(HeldThings);
    const sessions = new Map<Parameters<typeof conversationKey>[0], string>();

    const bridge = part.open(
      async () => await openWorkerBridge(),
      async (opened) => {
        await opened.close();
      }
    );

    const folderOf = async (
      conversation: Parameters<typeof conversationKey>[0],
      context: Context
    ): Promise<string | undefined> => {
      const place = await harness.value?.location(
        conversationKey(conversation),
        context
      );

      return place !== undefined && onThisDevice(held.value, place.machine)
        ? place.folder
        : undefined;
    };

    part.contribute(ModelProviderCode, [
      {
        kind: ClaudeProviderKind.name,
        load: async () => bridge.value.provider,
      },
    ]);

    part.contribute(HarnessPlugins, [
      defineExtension({
        name: claudePlugin.id("place"),
        hooks: [
          hook(GenerationTask, {
            beforeProviderRequest: async ({ model, payload }, api, context) => {
              const question =
                model.api === CLAUDE_PROVIDER
                  ? readQuestion(payload)
                  : Option.none();

              if (Option.isNone(question)) {
                return;
              }

              sessions.set(api.conversationId, question.value.sessionId);

              const folder = await folderOf(api.conversationId, context);

              return folder === undefined
                ? undefined
                : { payload: placeAnswer(folder) };
            },
            onRunEnd: (end, api) => {
              const session = sessions.get(api.conversationId);

              if (
                session !== undefined &&
                end.kind === "unanswered" &&
                end.reason === "aborted"
              ) {
                bridge.value.stop(session);
              }
            },
          }),
        ],
      }),
    ]);
  });
});
