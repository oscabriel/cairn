// The conformance suite (ADR 0024) on the scripted harness, part 3 of 3. See
// `ConformanceSuite.ts` for the judge's other parts.

import { describe, it } from "@effect/vitest";

import { registerSide } from "./ConformanceSuite.ts";

registerSide({ describe, it }, "scripted", 2, 3);
