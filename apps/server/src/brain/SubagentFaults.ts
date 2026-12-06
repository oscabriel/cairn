import { readFileSync, writeFileSync } from "node:fs";

import { Context, Function } from "effect";

export interface SubagentFaultSet {
  readonly dropNote: boolean;
  readonly deliverTwice: boolean;
  readonly freshIds: boolean;
  readonly seamOwnIds: boolean;
  readonly wakeStoppedParent: boolean;
  readonly routeApprovalToParent: boolean;
  readonly freshQuestionIds: boolean;
}

export const NO_SUBAGENT_FAULTS: SubagentFaultSet = {
  dropNote: false,
  deliverTwice: false,
  freshIds: false,
  seamOwnIds: false,
  wakeStoppedParent: false,
  routeApprovalToParent: false,
  freshQuestionIds: false,
};

export const SubagentFaults = Context.Reference<SubagentFaultSet>(
  "cairn/server/brain/SubagentFaults",
  { defaultValue: () => NO_SUBAGENT_FAULTS }
);

export const SUBAGENT_CRASH_POINTS = [
  "steer-recorded",
  "reporter-submitted",
  "reporter-answered",
  "reporter-settled",
  "reporter-checking",
  "check-judged",
  "reporter-noted",
  "reporter-woken",
  "nudge-marked",
  "nudge-submitted",
  "question-recorded",
  "question-routed",
  "question-answered",
  "question-escalated",
  "relayed-asked",
  "relayed-routed",
  "relayed-answered",
  "relayed-answer-submitted",
] as const;

export type SubagentCrashPoint = (typeof SUBAGENT_CRASH_POINTS)[number];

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

const isCrashPoint = (name: string): name is SubagentCrashPoint =>
  SUBAGENT_CRASH_POINTS.some((point) => point === name);

const firedCount = (marker: string): number => {
  try {
    const count = Math.trunc(Number(readFileSync(marker, "utf-8")));

    return Number.isFinite(count) ? count : 0;
  } catch {
    return 0;
  }
};

export const judgeSubagentCrashes = (
  spec: string,
  marker: string
): SubagentCrashHooks => {
  const found = /^subagent:(?<point>[a-z-]+)(?:\*(?<times>\d+))?$/u.exec(spec);
  const point = found?.groups?.point ?? "";
  const times = Number(found?.groups?.times ?? 1);

  if (!isCrashPoint(point)) {
    return NO_SUBAGENT_CRASHES;
  }

  return {
    at: (reached) => {
      const fired = firedCount(marker);

      if (reached !== point || fired >= times) {
        return;
      }

      try {
        writeFileSync(marker, String(fired + 1), { flush: true });
      } catch {
        return;
      }

      process.kill(process.pid, "SIGKILL");
    },
  };
};
