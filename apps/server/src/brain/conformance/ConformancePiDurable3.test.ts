import { describe, it } from "@effect/vitest";

import { registerSide } from "./ConformanceSuite.ts";

registerSide({ describe, it }, "pi-durable", 2, 4);
