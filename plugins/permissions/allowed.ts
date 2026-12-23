import type { Context } from "@earendil-works/pi-roam/v1";
import { defineDoc } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";

import type { PermissionMode } from "./modes.ts";
import { permissionsPlugin } from "./plugin.ts";

type AllowedTools = {
  under: string;
  tools: Array<string>;
};

const AllowedDoc = defineDoc<AllowedTools>({
  kind: permissionsPlugin.id("allowed"),
  version: 1,
  scope: "session",
  initial: () => ({ under: "", tools: [] }),
  checkpointWhen: () => true,
});

export interface Standing {
  readonly thing: string;
  readonly mode: PermissionMode;
  readonly since: number;
}

export const underOf = ({ thing, mode, since }: Standing): string =>
  `${mode}:${thing}:${since}`;

export const isAllowed = async (
  durable: OpenHarness["durable"],
  standing: Standing,
  tool: string,
  context: Context
): Promise<boolean> =>
  await durable.commit(async (tx) => {
    const allowed = await tx.doc(AllowedDoc);

    return allowed.under === underOf(standing) && allowed.tools.includes(tool);
  }, context);

export const allowForSession = async (
  durable: OpenHarness["durable"],
  standing: Standing,
  tool: string,
  context: Context
): Promise<void> => {
  await durable.commit(async (tx) => {
    const allowed = await tx.doc(AllowedDoc);
    const under = underOf(standing);

    if (allowed.under !== under) {
      allowed.under = under;
      allowed.tools = [];
    }

    if (!allowed.tools.includes(tool)) {
      allowed.tools.push(tool);
    }
  }, context);
};
