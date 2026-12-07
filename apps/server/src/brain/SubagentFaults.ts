import { Context, Function } from "effect";

export type SubagentCrashPoint =
  | "reporter-submitted"
  | "relayed-asked"
  | "reporter-checking"
  | "check-judged"
  | "reporter-settled";

export interface SubagentCrashHooks {
  readonly at: (point: SubagentCrashPoint) => void;
}

export const NO_SUBAGENT_CRASHES: SubagentCrashHooks = {
  at: Function.constVoid,
};

export const SubagentCrashes = Context.Reference<SubagentCrashHooks>(
  "cairn/server/brain/SubagentCrashes",
  { defaultValue: () => NO_SUBAGENT_CRASHES }
);
