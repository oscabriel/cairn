import { tmpdir } from "node:os";

import type { Api, Model } from "@earendil-works/pi-ai";
import { Context, Duration, Option } from "effect";

import type { SourceEnv } from "./ClaudeGuards.ts";
import type { LongContextSettings } from "./ClaudeModels.ts";
import { DEFAULT_LONG_CONTEXT } from "./ClaudeModels.ts";

export interface ClaudeSettingsValue {
  readonly catalog: ReadonlyArray<Model<Api>>;
  readonly env: SourceEnv;
  readonly executable: Option.Option<string>;
  readonly longContext: LongContextSettings;
  readonly fallbackCwd: string;
  readonly idleTimeToLive: Duration.Duration;
  readonly liveChildren: number;
  readonly stallAfter: Duration.Duration;
  readonly heldTimeToLive: Duration.Duration;
}

export const ClaudeSettings = Context.Reference<ClaudeSettingsValue>(
  "cairn/bridge/ClaudeSettings",
  {
    defaultValue: () => ({
      catalog: [],
      env: process.env,
      executable: Option.none(),
      longContext: DEFAULT_LONG_CONTEXT,
      fallbackCwd: tmpdir(),
      idleTimeToLive: Duration.minutes(10),
      liveChildren: 12,
      stallAfter: Duration.seconds(90),
      heldTimeToLive: Duration.minutes(30),
    }),
  }
);
