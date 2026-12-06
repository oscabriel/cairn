import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { PromptInput } from "@earendil-works/pi-durable";
import { defineExtension, LiveDoc, section } from "@earendil-works/pi-durable";
import { Effect, Option } from "effect";

import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { RunPins } from "./RunPins.ts";
import { SkillCatalog } from "./SkillCatalog.ts";

export const SKILLS_SECTION = "skills";

export const runKeyOf = async (
  input: PromptInput,
  context: ChordContext
): Promise<string> => {
  const live = await input.read.snapshot(
    LiveDoc,
    input.conversationId,
    context
  );

  const run = live?.run === undefined ? "idle" : String(live.run.taskId);

  return `${run}\0${input.agent.cwd ?? ""}`;
};

export const cwdOf = (input: PromptInput): Option.Option<string> =>
  Option.fromNullishOr(input.agent.cwd);

export const skillsExtension: Effect.Effect<CairnExtension> = Effect.gen(
  function* () {
    const catalog = yield* SkillCatalog;
    const pins = new RunPins<string>();

    return {
      order: ExtensionOrder.skills,
      extension: defineExtension({
        name: "skills",
        sections: [
          section(SKILLS_SECTION, async (input, context) => {
            const key = await runKeyOf(input, context);

            const text = pins.get(
              input.conversationId,
              key,
              () => catalog.refresh(cwdOf(input)).prompt
            );

            return text === "" ? undefined : text;
          }),
        ],
      }),
    };
  }
);
