import type { Static } from "@earendil-works/pi-roam/v1";
import {
  admin,
  arr,
  bool,
  EpochMs,
  method,
  nul,
  num,
  obj,
  oneOf,
  str,
  union,
} from "@earendil-works/pi-roam/v1";
import type { ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";

import { messages } from "./messages.ts";
import { claudePlugin } from "./plugin.ts";

export const CLAUDE_PROVIDER = "claude-bridge" as ProviderTypeId;

export const PlanWindow = obj({
  label: str(),
  usedPercent: num(),
  resetsAt: union([EpochMs, nul()]),
  exhausted: bool(),
});

export type PlanWindow = Static<typeof PlanWindow>;

export const ClaudeAccountState = obj({
  login: oneOf("signedIn", "signedOut", "thirdParty", "unknown"),
  plan: str(),
  state: oneOf("ok", "limited", "unavailable", "unknown"),
  windows: arr(PlanWindow),
  checkedAt: union([EpochMs, nul()]),
});

export type ClaudeAccountState = Static<typeof ClaudeAccountState>;

export const ClaudeProviderKind = claudePlugin.thing("claude", {
  implements: ModelProvider,
  version: 1,
  make: { atLeast: admin, for: "people" },
  state: { account: ClaudeAccountState },
  methods: { checkAccount: method(obj({})) },
  ticks: {
    plan: {
      label: messages.message("tickAccount"),
      for: "people",
      gives: ["account", "checkAccount"],
      atLeast: admin,
    },
  },
});
