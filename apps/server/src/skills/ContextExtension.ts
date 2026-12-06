import { defineExtension, section } from "@earendil-works/pi-durable";
import { Effect } from "effect";

import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import type { ContextRead } from "./ProjectContext.ts";
import { ProjectContext } from "./ProjectContext.ts";
import { RunPins } from "./RunPins.ts";
import { cwdOf, runKeyOf } from "./SkillsExtension.ts";

export const PROJECT_CONTEXT_SECTION = "project_context";

export const ADDENDUM_SECTION = "addendum";

export const contextExtension: Effect.Effect<CairnExtension> = Effect.gen(
  function* () {
    const context = yield* ProjectContext;
    const pins = new RunPins<ContextRead>();

    const pinned = (
      conversationId: number,
      key: string,
      input: Parameters<typeof cwdOf>[0]
    ) => pins.get(conversationId, key, () => context.read(cwdOf(input)));

    return {
      order: ExtensionOrder.context,
      extension: defineExtension({
        name: "context",
        sections: [
          section(ADDENDUM_SECTION, async (input, chord) => {
            const key = await runKeyOf(input, chord);
            const text = pinned(input.conversationId, key, input).addendum;

            return text === "" ? undefined : text;
          }),
          section(PROJECT_CONTEXT_SECTION, async (input, chord) => {
            const key = await runKeyOf(input, chord);

            const text = pinned(
              input.conversationId,
              key,
              input
            ).projectContext;

            return text === "" ? undefined : text;
          }),
        ],
      }),
    };
  }
);
