import type { EpochMs } from "@earendil-works/pi-roam/v1";
import { Effect, Layer, ManagedRuntime, Option, Stream } from "effect";

import { ClaudeSdk } from "./bridge/ClaudeSdk.ts";
import { ClaudeSlots } from "./bridge/ClaudeSlots.ts";
import type { ClaudeUsageReading, UsageLogin } from "./bridge/ClaudeUsage.ts";
import { ClaudeUsage } from "./bridge/ClaudeUsage.ts";
import type { ClaudeAccountState } from "./contract.ts";

export const UNREAD_ACCOUNT: ClaudeAccountState = {
  login: "unknown",
  plan: "",
  state: "unknown",
  windows: [],
  checkedAt: null,
};

const LOGINS = {
  firstParty: "signedIn",
  none: "signedOut",
  thirdParty: "thirdParty",
  unknown: "unknown",
} as const satisfies Record<UsageLogin["kind"], ClaudeAccountState["login"]>;

export const accountState = (
  reading: ClaudeUsageReading
): ClaudeAccountState => ({
  login: LOGINS[reading.login.kind],
  plan: Option.getOrElse(reading.plan, () => ""),
  state: reading.state,
  windows: reading.windows.map((window) => ({
    label: window.label,
    usedPercent: Math.round(window.usedPercent),
    resetsAt: Option.getOrNull(window.resetsAt) as EpochMs | null,
    exhausted: window.exhausted,
  })),
  checkedAt: Option.getOrNull(reading.checkedAt) as EpochMs | null,
});

export interface AccountReader {
  readonly check: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export const openAccountReader = (
  show: (account: ClaudeAccountState) => void
): AccountReader => {
  const runtime = ManagedRuntime.make(
    ClaudeUsage.layerNoDeps.pipe(
      Layer.provide([ClaudeSdk.layer, ClaudeSlots.layer])
    )
  );

  runtime.runFork(
    Effect.flatMap(ClaudeUsage, (usage) =>
      Stream.runForEach(usage.changes, (reading) =>
        Effect.sync(() => {
          show(accountState(reading));
        })
      )
    )
  );

  return {
    check: async () => {
      await runtime.runPromise(
        Effect.flatMap(ClaudeUsage, (usage) => usage.probe)
      );
    },
    close: async () => {
      await runtime.dispose();
    },
  };
};
