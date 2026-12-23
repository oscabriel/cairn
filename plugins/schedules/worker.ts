import {
  agentTool,
  bool,
  defineFacet,
  obj,
  opt,
  str,
  unknown,
  Workspace,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import type { SessionObjects } from "@earendil-works/pi-roam/v1/worker/harness";
import {
  answered,
  defineTool,
  getThingWith,
  MAKER_NOTE,
  makeAsAgents,
  thingTools,
  WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";

import { Plan, ScheduleId, ScheduleKind, Standing } from "./contract.ts";
import { serveDelivery } from "./delivery.ts";

const FROM = `\`schedule\` from ${agentTool(Workspace.name, "things")} or a make's answer`;

const TIMING =
  '`timing` is `{ kind: "every", minutes }`, `{ kind: "daily", time: "09:30", days: [1, 2, 3, 4, 5], timeZone: "Europe/Madrid" }` (0 is Sunday) or `{ kind: "once", at }` (epoch milliseconds).';

const make = (here: SessionObjects["here"]) =>
  defineTool({
    name: "make",
    description: `Makes a schedule that sends \`plan.prompt\` on its own. In your session, each run is a message to you; in another place (${WORKSPACE_FROM}), each run starts a new session there. ${TIMING} ${MAKER_NOTE}`,
    parameters: obj({
      workspace: opt(WorkspaceId),
      name: str({ min: 1, max: 200 }),
      plan: Plan,
    }),
    structuredOutputSchema: obj({ schedule: ScheduleId }),
    execute: async ({ workspace, name, plan }, _api, context) =>
      answered({
        schedule: await chord(
          async (ctx) =>
            await makeAsAgents(
              here,
              workspace,
              ScheduleKind,
              { name, input: plan },
              ctx
            ),
          context
        ),
      }),
  });

const read = () =>
  defineTool({
    name: "read",
    description: `Reads a schedule's prompt and timing, whether it is on, when it runs next and how its last run went (${FROM}).`,
    parameters: obj({ schedule: ScheduleId }),
    structuredOutputSchema: obj({ plan: Plan, standing: Standing }),
    replay: "safe",
    execute: async ({ schedule }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const held = await getThingWith(ScheduleKind, schedule, "read", ctx);

          return { plan: held.plan.value, standing: held.standing.value };
        }, context)
      ),
  });

const change = () =>
  defineTool({
    name: "change",
    description: `Changes a schedule's plan, turns it on or off, or both (${FROM}). ${TIMING}`,
    parameters: obj({
      schedule: ScheduleId,
      plan: opt(Plan),
      enabled: opt(bool()),
    }),
    structuredOutputSchema: unknown(),
    execute: async ({ schedule, plan, enabled }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const held = await getThingWith(ScheduleKind, schedule, "edit", ctx);

          if (plan !== undefined) {
            await held.setPlan(plan, ctx);
          }

          if (enabled !== undefined) {
            await held.setEnabled({ enabled }, ctx);
          }

          return { changed: true };
        }, context)
      ),
  });

export default defineFacet((host, self) => {
  serveDelivery(host);

  thingTools(self, ScheduleKind, {
    description:
      "Schedules: prompts Pi sends on its own, every so often, at a time on chosen days, or once.",
    tools: ({ here }) => [make(here), read(), change()],
  });
});
