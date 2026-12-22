import { Effect, Option } from "effect";

import type { ToolDeclaration } from "./ClaudeMcp.ts";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type ChildSession =
  | { readonly kind: "new"; readonly sessionId: Option.Option<string> }
  | {
      readonly kind: "resume";
      readonly sessionId: string;
      readonly at: Option.Option<string>;
      readonly fork: boolean;
    };

export interface ChildOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly model: string;
  readonly builtinTools: ReadonlyArray<string>;
  readonly append: Option.Option<string>;
  readonly effort: Option.Option<Effort>;
  readonly thinking: "adaptive" | "disabled";
  readonly session: ChildSession;
  readonly tools: ReadonlyArray<ToolDeclaration>;
  readonly persistSession: boolean;
  readonly maxTurns: Option.Option<number>;
  readonly executable: Option.Option<string>;
}

export const CHILD_ENV = {
  ENABLE_CLAUDEAI_MCP_SERVERS: "0",
  DISABLE_AUTO_COMPACT: "1",
  CLAUDE_CODE_FORK_SUBAGENT: "0",
} as const;

export const QUIET_ENV = "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC";

const STRIPPED_ENV: ReadonlySet<string> = new Set(["CLAUDECODE"]);

const strippedPrefixes: ReadonlyArray<string> = [
  "ANTHROPIC_",
  "CAIRN_",
  "CLAUDE_CODE_",
];

const isStripped = (key: string): boolean =>
  STRIPPED_ENV.has(key) ||
  strippedPrefixes.some((prefix) => key.startsWith(prefix));

export type SourceEnv = Readonly<Record<string, string | undefined>>;

export const childEnv = (source: SourceEnv, quiet: boolean) => {
  const kept = Object.entries(source).flatMap(([key, value]) =>
    value === undefined || isStripped(key) || key === QUIET_ENV
      ? []
      : [[key, value] as const]
  );

  const quietEntries = quiet ? [[QUIET_ENV, "1"] as const] : [];

  return Object.fromEntries([
    ...kept,
    ...Object.entries(CHILD_ENV),
    ...quietEntries,
  ]);
};

export const CLAUDE_MD_EXCLUDES: ReadonlyArray<string> = [
  "**/CLAUDE.md",
  "**/AGENTS.md",
  "**/.claude/rules/**",
];

export const CLEANUP_PERIOD_DAYS = 3650;

export const TOOL_TIMEOUT_MS = 4 * 60 * 60 * 1000;

export type ChildRefusal =
  | { readonly kind: "tools"; readonly tools: ReadonlyArray<string> }
  | { readonly kind: "apiKeySource"; readonly source: string }
  | { readonly kind: "mcpServers"; readonly names: ReadonlyArray<string> };

export const refuseBuiltinTools = (
  options: ChildOptions
): Option.Option<ChildRefusal> =>
  options.builtinTools.length === 0
    ? Option.none()
    : Option.some({ kind: "tools", tools: options.builtinTools });

export interface InitReport {
  readonly apiKeySource: string;
  readonly tools: ReadonlyArray<string>;
  readonly mcpServers: ReadonlyArray<string>;
}

export const refuseInit = (
  init: InitReport,
  serverName: string
): Option.Option<ChildRefusal> => {
  if (init.apiKeySource !== "none") {
    return Option.some({ kind: "apiKeySource", source: init.apiKeySource });
  }

  const foreignServers = init.mcpServers.filter((name) => name !== serverName);

  if (foreignServers.length > 0) {
    return Option.some({ kind: "mcpServers", names: foreignServers });
  }

  const prefix = `mcp__${serverName}__`;
  const foreignTools = init.tools.filter((tool) => !tool.startsWith(prefix));

  return foreignTools.length > 0
    ? Option.some({ kind: "tools", tools: foreignTools })
    : Option.none();
};

export type AbortKind = "ended" | "abort" | "closing";

export const abortKind = (signal: AbortSignal, closing: boolean): AbortKind => {
  const reason: unknown = signal.reason;
  const real = reason instanceof DOMException && reason.name === "AbortError";

  if (!real) {
    return "ended";
  }

  return closing ? "closing" : "abort";
};

export const realAbortOf = (
  signal: Option.Option<AbortSignal>
): Effect.Effect<true> =>
  Option.match(signal, {
    onNone: () => Effect.never,
    onSome: (live) =>
      Effect.callback<true>((resume) => {
        const check = () => {
          if (live.aborted && abortKind(live, false) !== "ended") {
            resume(Effect.succeed(true));
          }
        };

        check();
        live.addEventListener("abort", check, { once: true });

        return Effect.sync(() => {
          live.removeEventListener("abort", check);
        });
      }),
  });

export const PI_PREAMBLE =
  "You are an expert coding assistant operating inside pi";

export const THIRD_PARTY_DOC_PATHS: ReadonlyArray<string> = [
  "docs/custom-provider.md",
  "docs/packages.md",
];

export const PI_PACKAGES_LINE = "pi packages";

const preambleAtLineStart = (text: string): boolean =>
  text.split("\n").some((line) => line.trimStart().startsWith(PI_PREAMBLE));

export const unsendableFindings = (text: string): ReadonlyArray<string> => {
  const findings: Array<string> = [];

  if (preambleAtLineStart(text)) {
    findings.push("pi's preamble at a line start");
  }

  if (THIRD_PARTY_DOC_PATHS.every((path) => text.includes(path))) {
    findings.push(`both ${THIRD_PARTY_DOC_PATHS.join(" and ")}`);
  }

  if (text.toLowerCase().includes(PI_PACKAGES_LINE)) {
    findings.push("pi's documentation routing line");
  }

  return findings;
};

export const isThirdPartyAppRejection = (text: string): boolean =>
  /third-party apps/iu.test(text) && /extra usage/iu.test(text);

export const THIRD_PARTY_APP_HINT =
  "Cairn: Anthropic treats this request's instructions as a third-party app. Check the session's instruction sections for pi's documentation line or another harness's prompt text.";

export const withThirdPartyAppHint = (message: string): string =>
  isThirdPartyAppRejection(message) && !message.includes(THIRD_PARTY_APP_HINT)
    ? `${message}\n\n${THIRD_PARTY_APP_HINT}`
    : message;

export const PLAN_QUOTA_PREFIX = "Claude plan quota exceeded";

const planWindowLabel = (type: string): Option.Option<string> => {
  switch (type) {
    case "five_hour": {
      return Option.some("five hour");
    }

    case "seven_day":
    case "seven_day_overage_included": {
      return Option.some("weekly");
    }

    case "seven_day_opus": {
      return Option.some("weekly Opus");
    }

    case "seven_day_sonnet": {
      return Option.some("weekly Sonnet");
    }

    case "overage": {
      return Option.some("extra usage");
    }

    default: {
      return Option.none();
    }
  }
};

export const planQuotaExceededText = (
  rateLimitType: Option.Option<string>
): string => {
  const label = Option.flatMap(rateLimitType, planWindowLabel);

  return Option.match(label, {
    onNone: () =>
      `${PLAN_QUOTA_PREFIX}: a plan window is spent. Send again after it resets.`,
    onSome: (window) =>
      `${PLAN_QUOTA_PREFIX}: the ${window} window is spent. Send again after it resets.`,
  });
};

export const PAID_CREDITS_TEXT = `${PLAN_QUOTA_PREFIX}: this turn started drawing on paid usage credits, which Claude subscription sessions never use. Pick an anthropic provider model to pay for it, or send again after the plan window resets.`;

export const ABORTED_TEXT = "Operation aborted";

export const CHILD_ENDED_TEXT =
  "Claude Code child terminated before the turn finished.";

export const STREAM_STALLED_TEXT =
  "Claude Code stream timed out with no output.";

export const CAPACITY_TEXT =
  "Claude bridge is overloaded: every live Claude Code child is in use.";

export const INIT_REFUSED_TEXT =
  "Claude bridge refused the child: it did not start on the subscription login with only Cairn's tools. Check the Claude Code login on the computer that runs Pi.";

export const PROMPT_REFUSED_TEXT =
  "Claude bridge refused the instructions: they carry pi's preamble or documentation lines, which Anthropic reads as a third-party app. Remove that text from the session's instructions.";

export const EMPTY_PROMPT_TEXT =
  "Claude bridge received a turn with nothing to send.";

export const ONE_SHOT_UNAVAILABLE_TEXT =
  "Claude bridge has no one-shot path for this request in this build.";

export const BRIDGE_FAILED_TEXT =
  "Claude bridge failed on this turn before Claude Code answered. Pi's log has the cause.";

export const claudeFailureText = (text: Option.Option<string>): string =>
  Option.match(
    Option.filter(text, (value) => value.trim().length > 0),
    {
      onNone: () => "Claude Code reported an error without a message.",
      onSome: withThirdPartyAppHint,
    }
  );
