import type { Static } from "@earendil-works/pi-roam/v1";
import {
  admin,
  bool,
  EpochMs,
  nul,
  Server,
  SessionId,
  ThingId,
  union,
  editor,
  int,
  method,
  obj,
  oneOf,
  str,
  viewer,
} from "@earendil-works/pi-roam/v1";

import { messages } from "./messages.ts";
import { PERMISSION_MODES } from "./modes.ts";
import { permissionsPlugin } from "./plugin.ts";

export const Mode = oneOf(...PERMISSION_MODES);

export const DEFAULT_MODE = "full-access";

export const PermissionsKind = permissionsPlugin.thing("permissions", {
  version: 1,
  make: { atLeast: editor, for: "people" },
  override: true,
  placeAtLeast: { people: editor, agents: admin },
  state: { mode: Mode, since: EpochMs },
  methods: { setMode: method(obj({ to: Mode })) },
  ticks: {
    read: {
      label: messages.message("tickRead"),
      gives: ["mode", "since"],
      atLeast: viewer,
    },
    edit: {
      label: messages.message("tickEdit"),
      for: "people",
      gives: ["read", "setMode"],
      atLeast: editor,
    },
  },
  input: obj({ mode: Mode }),
  seed: { name: "Permissions", input: { mode: DEFAULT_MODE } },
});

export const ModeSince = obj({ mode: Mode, since: EpochMs });

export const InEffect = permissionsPlugin.remote("in-effect", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  state: { thing: union([ThingId, nul()]) },
});

export const SHOWN_MAX = 20_000;

export const ToolApproval = permissionsPlugin.request("tool", {
  version: 1,
  input: obj({
    tool: str({ max: 300 }),
    shown: str({ max: SHOWN_MAX }),
    hidden: int({ min: 0 }),
    folder: str({ max: 4096 }),
  }),
  answer: obj({ allow: bool(), remember: bool() }),
  answeredBy: { atLeast: editor },
  raisedBy: "agents",
  workerRaise: true,
  notice: false,
  title: messages.message("requestTitle"),
  describe: ({ tool, shown }) => `${tool}: ${shown.slice(0, 300)}`,
  waiting: "Waiting for a person to allow this",
});

export type ToolApprovalInput = Static<typeof ToolApproval.input>;
