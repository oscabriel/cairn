import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
  serveRequestTypes,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";

import {
  DEFAULT_MODE,
  Mode,
  PermissionsKind,
  ToolApproval,
} from "./contract.ts";
import { permissionsPlugin } from "./plugin.ts";

const ModeValue = permissionsPlugin.thingValue(PermissionsKind, "mode", {
  version: 1,
  schema: Mode,
  empty: DEFAULT_MODE,
});

export default defineFacet((host, self) => {
  serveRequestTypes(self, [ToolApproval]);

  thingServer(host, PermissionsKind, {
    values: [ModeValue],
    implement: ({ thing, self: object }) => {
      const mode = ModeValue.at(object, thing);

      return {
        mode: () => mode.value,
        setMode: async ({ to }, ctx) => mode.update(() => to, ctx),
      };
    },
    making: async ({ thing, input }, ctx) => {
      await ModeValue.start(thing, input.mode, ctx);
    },
  });
});
