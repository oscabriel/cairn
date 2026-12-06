// The conformance suite (ADR 0024) on the pi-durable harness, part 3 of 4. See
// `ConformanceSuite.ts` for the judge's other parts.

import { describe, it } from "@effect/vitest";

import { registerSide } from "./ConformanceSuite.ts";

registerSide({ describe, it }, "pi-durable", 2, 4);
