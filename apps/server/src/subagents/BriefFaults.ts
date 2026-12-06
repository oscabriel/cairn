import { Context, Function, Schema } from "effect";

export const BriefFaultPoint = Schema.Literals([
  "go-commit",
  "start",
  "prepared",
  "created",
  "submitted",
  "tell",
]);

export type BriefFaultPoint = typeof BriefFaultPoint.Type;

export interface BriefFaultHooks {
  readonly at: (point: BriefFaultPoint) => void;
}

export const NO_BRIEF_FAULTS: BriefFaultHooks = { at: Function.constVoid };

export const BriefFaults = Context.Reference<BriefFaultHooks>(
  "cairn/server/subagents/BriefFaults",
  { defaultValue: () => NO_BRIEF_FAULTS }
);
