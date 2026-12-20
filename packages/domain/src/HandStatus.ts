import { Effect, Option, Schema } from "effect";

import {
  BranchName,
  DisplayText,
  HandPath,
  TrimmedNonEmptyString,
} from "./Types.ts";
import type { HandName, Title } from "./Types.ts";

export const HandHost = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][\w.@-]{0,127}$/u)
);

export const HandProgramPath = Schema.String.check(
  Schema.isPattern(/^\/[^\0\n\r]*$/u)
);

export const HandHome = Schema.String.check(
  Schema.isPattern(/^[\w./][\w./-]{0,511}$/u)
);

export const DEFAULT_HAND_HOME = ".cairn-hand";

export const HandConfig = Schema.Struct({
  host: HandHost,
  runtime: HandProgramPath,
  agent: HandProgramPath,
  home: HandHome.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_HAND_HOME))
  ),
});

export type HandConfig = typeof HandConfig.Type;

export const sameHandConfig = Schema.toEquivalence(HandConfig);

export const HandReach = Schema.Literals([
  "unknown",
  "reachable",
  "unreachable",
  "untrusted",
]);

export type HandReach = typeof HandReach.Type;

export const HandRuntimeState = Schema.Literals([
  "unknown",
  "ready",
  "missing",
]);

export type HandRuntimeState = typeof HandRuntimeState.Type;

export const HandAgentState = Schema.Literals([
  "unknown",
  "ready",
  "signed_out",
  "missing",
]);

export type HandAgentState = typeof HandAgentState.Type;

export const HandFact = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

export const HandSystem = Schema.Struct({ os: HandFact, arch: HandFact });

export type HandSystem = typeof HandSystem.Type;

export const HandAgent = Schema.Struct({
  provider: Schema.Literal("codex"),
  state: HandAgentState,
  version: Schema.OptionFromNullOr(HandFact),
});

export type HandAgent = typeof HandAgent.Type;

export const HandReport = Schema.Struct({
  reach: HandReach,
  detail: Schema.OptionFromNullOr(DisplayText),
  system: Schema.OptionFromNullOr(HandSystem),
  runtime: HandRuntimeState,
  agent: HandAgent,
});

export type HandReport = typeof HandReport.Type;

export const HandStatus = Schema.Struct({
  ...HandReport.fields,
  checkedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type HandStatus = typeof HandStatus.Type;

export const UNKNOWN_HAND_AGENT: HandAgent = {
  provider: "codex",
  state: "unknown",
  version: Option.none(),
};

export const HAND_TITLE_LIMIT = 64;

export const HAND_TITLE_RULE = `A machine's title is 1 to ${String(HAND_TITLE_LIMIT)} characters on one line, with no control characters and no spaces at either end.`;

const UNSHOWN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

export const HandTitle = Schema.String.check(
  Schema.makeFilter((title: string) =>
    title.length > 0 &&
    title.length <= HAND_TITLE_LIMIT &&
    title.trim() === title &&
    !UNSHOWN.test(title)
      ? undefined
      : HAND_TITLE_RULE
  )
);

export type HandTitle = typeof HandTitle.Type;

const UNSHOWN_RUNS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\s]+/gu;

export const shownHandTitle = (title: string): string => {
  const line = title.replaceAll(UNSHOWN_RUNS, " ").trim();

  return line.length <= HAND_TITLE_LIMIT
    ? line
    : `${line.slice(0, HAND_TITLE_LIMIT - 1).replace(/[\uD800-\uDBFF]$/u, "")}\u2026`;
};

export const machineText = (name: HandName, title: Option.Option<Title>) =>
  Option.match(
    Option.filter(Option.map(title, shownHandTitle), (shown) => shown !== ""),
    {
      onNone: (): string => name,
      onSome: (shown) => (shown === name ? name : `${shown} (${name})`),
    }
  );

export const threadsText = (
  titles: ReadonlyArray<Option.Option<Title>>
): string => {
  const named = titles.flatMap(Option.toArray).map((title) => `“${title}”`);
  const unnamed = titles.length - named.length;

  return [
    ...named,
    ...(unnamed === 0
      ? []
      : [
          unnamed === 1
            ? "a thread with no title"
            : `${String(unnamed)} threads with no title`,
        ]),
  ].join(", ");
};

export const UNCHECKED_HAND: HandStatus = {
  reach: "unknown",
  detail: Option.none(),
  system: Option.none(),
  runtime: "unknown",
  agent: UNKNOWN_HAND_AGENT,
  checkedAt: Option.none(),
};

export const HandFolderInfo = Schema.Struct({
  folder: HandPath,
  isGit: Schema.Boolean,
  branch: Schema.OptionFromNullOr(BranchName),
});

export type HandFolderInfo = typeof HandFolderInfo.Type;

export const HandUnavailable = Schema.Literals([
  "unreachable",
  "untrusted",
  "runtime_missing",
  "agent_missing",
  "agent_signed_out",
]);

export type HandUnavailable = typeof HandUnavailable.Type;

export const HandUncertain = Schema.Literals(["never_checked", "cannot_tell"]);

export type HandUncertain = typeof HandUncertain.Type;

export const HandReadiness = Schema.Union([
  Schema.TaggedStruct("Ready", {}),
  Schema.TaggedStruct("Unavailable", { reason: HandUnavailable }),
  Schema.TaggedStruct("Unknown", { reason: HandUncertain }),
]);

export type HandReadiness = typeof HandReadiness.Type;

const unavailableBecause = (reason: HandUnavailable): HandReadiness => ({
  _tag: "Unavailable",
  reason,
});

export const handReadinessOf = (status: HandStatus): HandReadiness => {
  if (status.reach === "unreachable" || status.reach === "untrusted") {
    return unavailableBecause(status.reach);
  }

  if (status.runtime === "missing") {
    return unavailableBecause("runtime_missing");
  }

  if (status.agent.state === "missing") {
    return unavailableBecause("agent_missing");
  }

  if (status.agent.state === "signed_out") {
    return unavailableBecause("agent_signed_out");
  }

  if (
    status.reach === "reachable" &&
    status.runtime === "ready" &&
    status.agent.state === "ready"
  ) {
    return { _tag: "Ready" };
  }

  return {
    _tag: "Unknown",
    reason: Option.isNone(status.checkedAt) ? "never_checked" : "cannot_tell",
  };
};

const UNAVAILABLE_TEXT: Readonly<Record<HandUnavailable, string>> = {
  unreachable: "it cannot be reached over SSH",
  untrusted:
    "the brain's SSH setup does not trust it, or it does not let the brain in",
  runtime_missing:
    "the runtime registered for it is not there or cannot be executed",
  agent_missing:
    "Codex is not at the path registered for it or cannot be executed",
  agent_signed_out: "Codex is signed out there",
};

const UNCERTAIN_TEXT: Readonly<Record<HandUncertain, string>> = {
  never_checked: "it has not been checked yet",
  cannot_tell: "its last check could not tell whether work can run there",
};

export const handReadinessText = (readiness: HandReadiness): string => {
  switch (readiness._tag) {
    case "Ready": {
      return "ready";
    }
    case "Unavailable": {
      return `unavailable: ${UNAVAILABLE_TEXT[readiness.reason]}`;
    }
    case "Unknown": {
      return `unknown: ${UNCERTAIN_TEXT[readiness.reason]}`;
    }
    default: {
      return readiness satisfies never;
    }
  }
};

export const HandUnsupported = Schema.Literals([
  "claude",
  "model",
  "read_only",
  "done_when",
  "worktree",
  "budget",
  "output_schema",
  "terminals",
  "files",
  "checkpoints",
]);

export type HandUnsupported = typeof HandUnsupported.Type;

export const HAND_UNSUPPORTED: Readonly<Record<HandUnsupported, string>> = {
  claude: "Claude, or any agent other than Codex",
  model: "choosing a model",
  read_only: "read-only mode",
  done_when: "done_when checks",
  worktree: "worktrees",
  budget: "budgets",
  output_schema: "typed results (output_schema)",
  terminals: "terminals",
  files: "browsing files",
  checkpoints: "checkpoints",
};

export const HAND_UNSUPPORTED_TEXT: ReadonlyArray<string> =
  HandUnsupported.literals.map((feature) => HAND_UNSUPPORTED[feature]);

export const LOCATIONS_TEXT =
  "Each location is a separate checkout, and Cairn never copies or syncs work between them.";
