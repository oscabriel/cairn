import { describe, it } from "@effect/vitest";

import { registerSide } from "./ConformanceSuite.ts";

registerSide({ describe, it }, "scripted", 2, 3);
