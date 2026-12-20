import { HAND_UNSUPPORTED_TEXT } from "@cairn/domain/HandStatus";
import type {
  HandAgent,
  HandReach,
  HandReadiness,
  HandRuntimeState,
  HandStatus,
} from "@cairn/domain/HandStatus";
import { DateTime, Option } from "effect";

import type { Status } from "../../kit/Badge.ts";
import { formatFullTimestamp } from "../thread/TimeFormat.ts";

export const HOST_REACH: Readonly<Record<HandReach, Status>> = {
  unknown: { tone: "neutral", mark: "todo", word: "Unknown" },
  reachable: { tone: "done", mark: "done", word: "Reachable" },
  unreachable: { tone: "failed", mark: "failed", word: "Unreachable" },
  untrusted: { tone: "waiting", mark: "warning", word: "No SSH trust" },
};

const NOT_CHECKED: Status = {
  tone: "neutral",
  mark: "todo",
  word: "Not checked",
};

export const reachStatus = ({
  reach,
  checkedAt,
}: Pick<HandStatus, "reach" | "checkedAt">): Status =>
  reach === "unknown" && Option.isNone(checkedAt)
    ? NOT_CHECKED
    : HOST_REACH[reach];

const AGENT_STATUS: Readonly<Record<HandAgent["state"], Status>> = {
  unknown: { tone: "neutral", mark: "todo", word: "Unknown" },
  ready: { tone: "done", mark: "done", word: "Ready" },
  signed_out: { tone: "waiting", mark: "warning", word: "Signed out" },
  missing: { tone: "failed", mark: "failed", word: "Not found" },
};

export const agentStatus = ({ state, version }: HandAgent): Status => ({
  ...AGENT_STATUS[state],
  word:
    state === "ready"
      ? ["Ready", ...Option.toArray(version)].join(", ")
      : AGENT_STATUS[state].word,
});

const RUNTIME_STATUS: Readonly<Record<HandRuntimeState, Status>> = {
  unknown: { tone: "neutral", mark: "todo", word: "Unknown" },
  ready: { tone: "done", mark: "done", word: "Ready" },
  missing: { tone: "failed", mark: "failed", word: "Not found" },
};

export const runtimeStatus = (state: HandRuntimeState): Status =>
  RUNTIME_STATUS[state];

const readinessWord = (
  tone: Status["tone"],
  mark: Status["mark"],
  word: string
): Status => ({ tone, mark, word });

const NOT_READY: Readonly<
  Record<Extract<HandReadiness, { _tag: "Unavailable" }>["reason"], Status>
> = {
  unreachable: HOST_REACH.unreachable,
  untrusted: HOST_REACH.untrusted,
  runtime_missing: readinessWord("failed", "failed", "Runtime not found"),
  agent_missing: readinessWord("failed", "failed", "Codex not found"),
  agent_signed_out: readinessWord("waiting", "warning", "Codex signed out"),
};

export const readinessStatus = (readiness: HandReadiness): Status => {
  if (readiness._tag === "Ready") {
    return RUNTIME_STATUS.ready;
  }

  if (readiness._tag === "Unavailable") {
    return NOT_READY[readiness.reason];
  }

  return readiness.reason === "never_checked"
    ? NOT_CHECKED
    : HOST_REACH.unknown;
};

export const statusAdvice = ({
  runtime,
  agent,
}: HandStatus): ReadonlyArray<string> => [
  ...(runtime === "missing"
    ? ["Nothing runs at the runtime path. Correct the path, then check again."]
    : []),
  ...(agent.state === "signed_out"
    ? ["Sign in to Codex on that machine, then check again."]
    : []),
  ...(agent.state === "missing"
    ? ["Nothing runs at the Codex path. Correct the path, then check again."]
    : []),
];

const SYSTEM_NAME: Readonly<Record<string, string>> = { Darwin: "macOS" };

export const systemText = (
  status: Pick<HandStatus, "system">
): Option.Option<string> =>
  Option.map(
    status.system,
    ({ os, arch }) => `${SYSTEM_NAME[os] ?? os}, ${arch}`
  );

export const checkedText = (
  checkedAt: Option.Option<DateTime.Utc>,
  zone?: DateTime.TimeZone
): string =>
  Option.match(checkedAt, {
    onNone: () => "Never checked",
    onSome: (at) =>
      `Checked ${formatFullTimestamp(DateTime.toEpochMillis(at), zone)}`,
  });

export const NOT_ON_A_HAND_TEXT = `Not on a hand yet: ${HAND_UNSUPPORTED_TEXT.join(", ")}.`;
