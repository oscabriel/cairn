import type { EpochMs, Static } from "@earendil-works/pi-roam/v1";
import { defineFacet, epochNow } from "@earendil-works/pi-roam/v1";
import {
  serveRequestTypes,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";

import {
  DEFAULT_MODE,
  ModeSince,
  PermissionsKind,
  ToolApproval,
} from "./contract.ts";
import { serveInEffect } from "./in-effect.ts";
import { permissionsPlugin } from "./plugin.ts";

const NO_MODE: Static<typeof ModeSince> = {
  mode: DEFAULT_MODE,
  since: 0 as EpochMs,
};

const ModeValue = permissionsPlugin.thingValue(PermissionsKind, "mode", {
  version: 1,
  schema: ModeSince,
  empty: NO_MODE,
});

export default defineFacet((host, self) => {
  serveRequestTypes(self, [ToolApproval]);
  serveInEffect(host);

  thingServer(host, PermissionsKind, {
    values: [ModeValue],
    implement: ({ thing, self: object }) => {
      const kept = ModeValue.at(object, thing);

      return {
        mode: () => object.derive([kept.value], ([{ mode }]) => mode),
        since: () => object.derive([kept.value], ([{ since }]) => since),
        setMode: async ({ to }, ctx) =>
          kept.update(
            (now) => (now.mode === to ? now : { mode: to, since: epochNow() }),
            ctx
          ),
      };
    },
    making: async ({ thing, input }, ctx) => {
      await ModeValue.start(
        thing,
        { mode: input.mode, since: epochNow() },
        ctx
      );
    },
  });
});
