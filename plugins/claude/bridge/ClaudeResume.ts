import { Option } from "effect";

import type { Effort } from "./ClaudeGuards.ts";
import type { HeldState, InstructionState } from "./ClaudeInstructions.ts";
import { heldOf, renderInstructions } from "./ClaudeInstructions.ts";
import type { FoundStamp } from "./ClaudeStamp.ts";
import { latestStamp, stampMatches } from "./ClaudeStamp.ts";
import type { ConversationMessage } from "./ClaudeTranscript.ts";

export interface IdleChild {
  readonly ccSessionId: string;
  readonly cwd: string;
  readonly cliModel: string;
  readonly effort: Option.Option<Effort>;
  readonly thinking: "adaptive" | "disabled";
}

export interface ResumeMemory {
  readonly heldOwnsResults: boolean;
  readonly idle: Option.Option<IdleChild>;
  readonly uncertain: ReadonlySet<string>;
}

export interface ResumeInput {
  readonly piSessionId: string;
  readonly messages: ReadonlyArray<ConversationMessage>;
  readonly cwd: string;
  readonly cliModel: string;
  readonly effort: Option.Option<Effort>;
  readonly thinking: "adaptive" | "disabled";
  readonly memory: ResumeMemory;
}

export type FreshReason =
  | "first-turn"
  | "no-stamp"
  | "history-diverged"
  | "other-provider"
  | "cwd-changed"
  | "model-changed";

export type ResumeDecision =
  | { readonly kind: "deliver" }
  | { readonly kind: "reuse"; readonly ccSessionId: string }
  | {
      readonly kind: "resume";
      readonly found: FoundStamp;
      readonly fork: boolean;
    }
  | { readonly kind: "fork-stamped"; readonly found: FoundStamp }
  | {
      readonly kind: "fresh";
      readonly reason: FreshReason;
      readonly seed: boolean;
      readonly preferredId: Option.Option<string>;
    };

const onlyInputsAfter = (
  messages: ReadonlyArray<ConversationMessage>,
  index: number
): boolean =>
  messages
    .slice(index + 1)
    .every(
      (message) => message.role === "user" || message.role === "toolResult"
    );

const effortKey = (effort: Option.Option<Effort>): string =>
  Option.getOrElse(effort, () => "default");

const EMPTY_TEXT_HASH = heldOf({ base: "", sections: new Map() }).base;

export const HELD_APPEND_PLACEHOLDER = "(no session instructions)";

const heldHadAppend = (held: HeldState): boolean =>
  held.base !== EMPTY_TEXT_HASH ||
  Object.values(held.sections).some((hash) => hash !== EMPTY_TEXT_HASH);

export const resumeAppend = (
  held: HeldState,
  state: InstructionState
): Option.Option<string> =>
  heldHadAppend(held)
    ? Option.orElseSome(
        renderInstructions(state),
        () => HELD_APPEND_PLACEHOLDER
      )
    : Option.none();

const fresh = (reason: FreshReason): ResumeDecision => ({
  kind: "fresh",
  reason,
  seed: true,
  preferredId: Option.none(),
});

export const decideResume = (input: ResumeInput): ResumeDecision => {
  if (input.memory.heldOwnsResults) {
    return { kind: "deliver" };
  }

  const found = latestStamp(input.messages);

  if (Option.isNone(found)) {
    const hasHistory = input.messages.some(
      (message) => message.role === "assistant"
    );

    return hasHistory
      ? fresh("no-stamp")
      : {
          kind: "fresh",
          reason: "first-turn",
          seed: false,
          preferredId: Option.some(input.piSessionId),
        };
  }

  const { stamp } = found.value;

  if (!onlyInputsAfter(input.messages, found.value.index)) {
    return fresh("other-provider");
  }

  if (!stampMatches(input.messages, found.value)) {
    return fresh("history-diverged");
  }

  if (stamp.cwd !== input.cwd) {
    return fresh("cwd-changed");
  }

  if (stamp.cliModel !== input.cliModel) {
    return fresh("model-changed");
  }

  if (stamp.piSessionId !== input.piSessionId) {
    return { kind: "fork-stamped", found: found.value };
  }

  const tail = input.messages.slice(found.value.index + 1);

  const onlyUserTail =
    tail.length > 0 && tail.every((message) => message.role === "user");

  const reusable = Option.filter(
    input.memory.idle,
    (idle) =>
      onlyUserTail &&
      idle.ccSessionId === stamp.ccSessionId &&
      idle.cwd === input.cwd &&
      idle.cliModel === input.cliModel &&
      idle.thinking === input.thinking &&
      effortKey(idle.effort) === effortKey(input.effort)
  );

  if (Option.isSome(reusable)) {
    return { kind: "reuse", ccSessionId: reusable.value.ccSessionId };
  }

  return {
    kind: "resume",
    found: found.value,
    fork: input.memory.uncertain.has(stamp.ccSessionId),
  };
};
