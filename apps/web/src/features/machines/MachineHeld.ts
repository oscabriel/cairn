import { HandHeldCode } from "@cairn/domain/HandRequests";
import { ThreadId } from "@cairn/domain/Ids";
import type { HandMachine } from "@cairn/domain/views/MachinesView";
import { Schema } from "effect";

import type { Status } from "../../kit/Badge.ts";

export const HandHold = Schema.Struct({
  code: HandHeldCode,
  threadIds: Schema.Array(ThreadId),
  unconfirmed: Schema.Array(ThreadId),
});

export type HandHold = typeof HandHold.Type;

export type HeldChange = "connection" | "removal";

const threadsWord = (count: number): string =>
  count === 1 ? "1 thread" : `${String(count)} threads`;

const CANNOT: Readonly<Record<HeldChange, string>> = {
  connection: "its connection cannot be changed",
  removal: "it cannot be removed",
};

export const holdText = (
  title: string,
  { code, threadIds, unconfirmed }: HandHold,
  change: HeldChange
): string => {
  if (code === "hand_busy") {
    return [
      `Work is open on ${title}, so ${CANNOT[change]} now. Stop ${threadIds.length === 1 ? "this thread" : "these threads"} first, or wait for the work to end.`,
      ...(unconfirmed.length === 0
        ? []
        : [
            `${title} has also not confirmed how earlier work ended in ${threadsWord(unconfirmed.length)}.`,
          ]),
    ].join(" ");
  }

  const held = `${title} has not confirmed how earlier work ended in ${threadIds.length === 1 ? "this thread" : "these threads"}`;

  return change === "connection"
    ? `${held}, so ${CANNOT.connection} until it answers. Forcing does not work for this change. If ${title} will never answer, remove it instead.`
    : `${held}. Keep it until it answers, or remove it now without knowing.`;
};

export const forcedRemovalText = (title: string): string =>
  `Removing ${title} anyway means Cairn stops trying to reach it. Those runs keep the outcome they have now, and what they did there stays unconfirmed.`;

export const holdingStatuses = ({
  working,
  unconfirmed,
}: Pick<HandMachine, "unconfirmed" | "working">): ReadonlyArray<Status> => [
  ...(working === 0
    ? []
    : [
        {
          tone: "working",
          mark: "busy",
          word: `${threadsWord(working)} working`,
        } as const,
      ]),
  ...(unconfirmed === 0
    ? []
    : [
        {
          tone: "waiting",
          mark: "warning",
          word: `${threadsWord(unconfirmed)} not confirmed`,
        } as const,
      ]),
];
