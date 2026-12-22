import type { RunId } from "@cairn/domain/Ids";
import { ModelSpec } from "@cairn/domain/Types";
import type {
  DisplayText,
  RunFailureClass,
  RunOutcome,
  SpendReceipt,
} from "@cairn/domain/Types";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { Number as Num, Option, Schema } from "effect";

import { runIdOfTask } from "./PiHarness.ts";
import { isEnded } from "./RunLedger.ts";
import type { RunTask } from "./RunLedger.ts";

export const UNPRICED_RECEIPT: SpendReceipt = {
  model: Option.none(),
  basis: "unpriced",
  tokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
};

export interface RunUsage {
  readonly model: Option.Option<ModelSpec>;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly listMicros: number;
}

export const NO_RUN_USAGE: RunUsage = {
  model: Option.none(),
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  listMicros: 0,
};

const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

const countOf = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

const MICROS_PER_UNIT = 1_000_000;

const assistantMessagesIn = (
  entries: ReadonlyArray<EntryRecord>,
  keep: (entry: EntryRecord) => boolean
) =>
  entries
    .filter(keep)
    .flatMap((entry) => entry.model ?? [])
    .flatMap((message) => (message.role === "assistant" ? [message] : []));

type AssistantMessage = ReturnType<typeof assistantMessagesIn>[number];

const usageOfMessages = (
  messages: ReadonlyArray<AssistantMessage>
): RunUsage => {
  const total = (count: (usage: AssistantMessage["usage"]) => number): number =>
    Num.sumAll(messages.map((message) => countOf(count(message.usage))));

  return {
    model: Option.firstSomeOf(
      messages
        .toReversed()
        .map((message) =>
          decodeModelSpec(`${message.provider}/${message.model}`)
        )
    ),
    inputTokens: total((usage) => usage.input),
    outputTokens: total((usage) => usage.output),
    cacheReadTokens: total((usage) => usage.cacheRead),
    cacheWriteTokens: total((usage) => usage.cacheWrite),
    listMicros: total((usage) => usage.cost.total * MICROS_PER_UNIT),
  };
};

export const runUsageOf = (
  entries: ReadonlyArray<EntryRecord>,
  taskId: number
): RunUsage =>
  usageOfMessages(
    assistantMessagesIn(entries, (entry) => Number(entry.byTaskId) === taskId)
  );

export const conversationUsageOf = (
  entries: ReadonlyArray<EntryRecord>
): RunUsage => usageOfMessages(assistantMessagesIn(entries, () => true));

export const lastAssistantText = (
  entries: ReadonlyArray<EntryRecord>
): Option.Option<string> =>
  Option.fromUndefinedOr(
    assistantMessagesIn(entries, () => true)
      .map((message) =>
        message.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("")
      )
      .findLast((text) => text.trim().length > 0)
  );

export const receiptOfUsage = (usage: RunUsage): SpendReceipt => {
  const tokens =
    usage.inputTokens +
    usage.outputTokens +
    usage.cacheReadTokens +
    usage.cacheWriteTokens;
  const priced = usage.listMicros > 0;

  return {
    model: usage.model,
    basis: priced ? "metered" : "unpriced",
    tokens,
    listMicros: usage.listMicros,
    unpricedTokens: priced ? 0 : tokens,
  };
};

const laterRunIn = (
  runs: ReadonlyArray<RunTask>,
  conversationId: number,
  taskId: number
): Option.Option<RunId> =>
  Option.map(
    Option.fromUndefinedOr(
      runs.findLast(
        (other) => other.conversationId === conversationId && other.id > taskId
      )
    ),
    (successor) => runIdOfTask(successor.id)
  );

export const successorIn = (
  runs: ReadonlyArray<RunTask>,
  task: RunTask
): Option.Option<RunId> => laterRunIn(runs, task.conversationId, task.id);

export const failureClassOf = (message: string): RunFailureClass => {
  const lower = message.toLowerCase();

  if (/usage limit|rate limit|quota|\b429\b/u.test(lower)) {
    return "usage_limit";
  }

  if (/network|socket|econn|timed out|fetch failed/u.test(lower)) {
    return "transport_error";
  }

  return lower.length > 0 ? "provider_error" : "unknown";
};

const FAILURE_DETAIL_MAX_LENGTH = 500;

const SECRET_SHAPES: ReadonlyArray<RegExp> = [
  /\bbearer\s+[\w.~+/=-]+/giu,
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abpr])[-_][\w-]{8,}/gu,
  /\bAIza[\w-]{20,}/gu,
  /\b(?:x-api-key|api[-_]?key|access[-_]?token)["']?\s*[:=]\s*["']?[^\s"',;)]+/giu,
  /(?<=:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/gu,
];

const failureDetailOf = (message: string): Option.Option<DisplayText> => {
  let scrubbed = message;

  for (const shape of SECRET_SHAPES) {
    scrubbed = scrubbed.replaceAll(shape, "[redacted]");
  }

  const redacted = scrubbed.trim();

  if (redacted.length === 0) {
    return Option.none();
  }

  return Option.some(
    redacted.length > FAILURE_DETAIL_MAX_LENGTH
      ? `${redacted.slice(0, FAILURE_DETAIL_MAX_LENGTH - 1).trimEnd()}…`
      : redacted
  );
};

export interface Settlement {
  readonly outcome: RunOutcome;
  readonly errorClass: Option.Option<RunFailureClass>;
  readonly errorDetail: Option.Option<DisplayText>;
}

export const settlementOf = (task: RunTask): Option.Option<Settlement> => {
  if (!isEnded(task)) {
    return Option.none();
  }

  const outcome = Option.getOrElse(
    Option.map(task.outcome, (found) => found.status),
    () => "failed"
  );

  if (outcome === "completed") {
    return Option.some({
      outcome: "completed",
      errorClass: Option.none(),
      errorDetail: Option.none(),
    });
  }

  if (outcome === "aborted") {
    return Option.some({
      outcome: "stopped",
      errorClass: Option.none(),
      errorDetail: Option.none(),
    });
  }

  const message = Option.getOrElse(
    Option.flatMap(task.outcome, (found) => found.message),
    () => ""
  );

  return Option.some({
    outcome: "failed",
    errorClass: Option.some(failureClassOf(message)),
    errorDetail: failureDetailOf(message),
  });
};
