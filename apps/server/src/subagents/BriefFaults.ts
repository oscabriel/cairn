import { Context, Function } from "effect";

export type BriefFaultPoint = "start" | "tell";

export interface BriefFaultHooks {
  readonly at: (point: BriefFaultPoint) => void;
}

export const NO_BRIEF_FAULTS: BriefFaultHooks = { at: Function.constVoid };

export const BriefFaults = Context.Reference<BriefFaultHooks>(
  "cairn/server/subagents/BriefFaults",
  { defaultValue: () => NO_BRIEF_FAULTS }
);
