import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";

import { answersIn, TestPi, toolResultsIn } from "../../../tools/roam-kit.ts";
import { ClaudeProviderKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const live = process.env.CAIRN_LIVE_CLAUDE === "1";

it(
  "answers through the claude program with Pi's own tools",
  { skip: live ? false : "set CAIRN_LIVE_CLAUDE=1 to use the real login" },
  async () => {
    const pi = await TestPi.open([ROOT]);

    try {
      const provider = await pi.asServer(async (ctx) => {
        const made = await makeThing(
          await ctx.get(Things, {}),
          ClaudeProviderKind,
          {
            workspace: pi.home,
            name: "Claude",
            input: {},
            by: { kind: "person", person: pi.owner.person },
          },
          ctx
        );

        return made.thing;
      });

      const session = await pi.session({
        provider,
        model: ids.model("claude-haiku-5-5"),
        thinking: "off",
      });

      await pi.send(
        session,
        "Run the shell command `echo cairn-$((40+2))` with your tools, then reply with only its output."
      );

      const view = await pi.viewWhen(session, "Claude's answer", (now) =>
        answersIn(now).some((text) => text.includes("cairn-42"))
      );

      assert.ok(toolResultsIn(view).some((text) => text.includes("cairn-42")));
    } finally {
      await pi.close();
    }
  }
);
