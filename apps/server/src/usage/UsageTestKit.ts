import type { ProviderStatus } from "@cairn/protocol/Models";
import { Effect, Layer, Option } from "effect";

import { PiModelSource } from "../models/PiModelSource.ts";

export const OPENCODE_GO_READY: ProviderStatus = {
  provider: "opencode-go",
  name: "OpenCode Go",
  credential: "api-key",
  state: "ready",
  detail: Option.none(),
};

export const providersOf = (statuses: ReadonlyArray<ProviderStatus>) =>
  Layer.succeed(
    PiModelSource,
    PiModelSource.of({
      catalog: () => Effect.die("not used by this test"),
      providers: Effect.succeed(statuses),
    })
  );
