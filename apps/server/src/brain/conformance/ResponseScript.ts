import type { ThreadId } from "@cairn/protocol/Ids";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Deferred, Duration, Effect, Option } from "effect";
import type { Schema } from "effect";

import { isJsonRecord, resolveAliases } from "./ThreadAliases.ts";
import type { ThreadAliases } from "./ThreadAliases.ts";
import type { ModelLine } from "./Transcript.ts";

interface Step {
  readonly line: ModelLine;
  readonly hold: Option.Option<Deferred.Deferred<true>>;
  taken: boolean;
}

const ALIAS_WAIT = Duration.seconds(2);

const ALIAS_POLL = Duration.millis(10);

const argumentsOf = (
  line: ModelLine["toolCalls"],
  aliases: ThreadAliases
): ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly arguments: { [key: string]: Schema.Json };
}> =>
  (line ?? []).map((call) => {
    const resolved = resolveAliases(call.arguments, aliases);

    return {
      id: call.id,
      name: call.name,
      arguments: isJsonRecord(resolved)
        ? Object.fromEntries(Object.entries(resolved))
        : {},
    };
  });

const messageOf = (
  line: ModelLine,
  aliases: ThreadAliases
): AssistantMessage => {
  const calls = argumentsOf(line.toolCalls, aliases).map((call) =>
    fauxToolCall(call.name, call.arguments, { id: call.id })
  );

  if (calls.length > 0) {
    return fauxAssistantMessage(calls, { stopReason: "toolUse" });
  }

  if (line.stopReason === "error") {
    return fauxAssistantMessage(line.text ?? "", {
      stopReason: "error",
      errorMessage: line.errorMessage ?? "scripted failure",
    });
  }

  return fauxAssistantMessage(line.text ?? "");
};

const exhausted = () =>
  fauxAssistantMessage("", {
    stopReason: "error",
    errorMessage:
      "conformance script exhausted: the scenario has no model line for this request",
  });

const aborted = (request: Option.Option<AbortSignal>) =>
  Effect.callback<true>((resume) => {
    if (Option.isNone(request)) {
      return;
    }

    const signal = request.value;

    if (signal.aborted) {
      resume(Effect.succeed(true));

      return;
    }

    signal.addEventListener(
      "abort",
      () => {
        resume(Effect.succeed(true));
      },
      { once: true }
    );
  });

export interface SeenRequest {
  readonly tools: ReadonlyArray<string>;
  readonly firstInput: string;
}

export interface ResponseScript {
  next(
    signal: Option.Option<AbortSignal>,
    thread: Option.Option<ThreadId>,
    request: SeenRequest
  ): Effect.Effect<AssistantMessage>;
  requestsOf(thread: ThreadId): ReadonlyArray<SeenRequest>;
  release(label: string): Effect.Effect<void>;
}

export const responseScript = Effect.fnUntraced(function* (
  lines: ReadonlyArray<ModelLine>,
  aliases: ThreadAliases
) {
  const steps: Array<Step> = [];

  for (const line of lines) {
    const hold =
      line.hold === true
        ? Option.some(yield* Deferred.make<true>())
        : Option.none<Deferred.Deferred<true>>();

    steps.push({ line, hold, taken: false });
  }

  const aliasOf = (thread: Option.Option<ThreadId>) =>
    Effect.gen(function* () {
      if (Option.isNone(thread)) {
        return Option.none<string>();
      }

      const deadline = Duration.toMillis(ALIAS_WAIT);

      for (
        let waited = 0;
        waited < deadline;
        waited += Duration.toMillis(ALIAS_POLL)
      ) {
        const alias = aliases.aliasOf(thread.value);

        if (Option.isSome(alias)) {
          return alias;
        }

        yield* Effect.sleep(ALIAS_POLL);
      }

      return aliases.aliasOf(thread.value);
    });

  const seen: Array<{
    readonly thread: Option.Option<ThreadId>;
    readonly request: SeenRequest;
  }> = [];

  const next = (
    signal: Option.Option<AbortSignal>,
    thread: Option.Option<ThreadId>,
    request: SeenRequest
  ) =>
    Effect.gen(function* () {
      seen.push({ thread, request });

      const alias = yield* aliasOf(thread);

      const step = steps.find(
        (candidate) =>
          !candidate.taken &&
          (candidate.line.thread === undefined ||
            Option.isNone(thread) ||
            Option.contains(alias, candidate.line.thread))
      );

      if (step === undefined) {
        return exhausted();
      }

      step.taken = true;

      if (Option.isSome(step.hold)) {
        yield* Effect.raceFirst(
          Deferred.await(step.hold.value),
          aborted(signal)
        );
      }

      return messageOf(step.line, aliases);
    });

  const release = (label: string) =>
    Effect.forEach(
      steps.filter((step) => step.line.label === label),
      (step) =>
        Option.match(step.hold, {
          onNone: () => Effect.succeed(true),
          onSome: (hold) => Deferred.succeed(hold, true),
        }),
      { discard: true }
    );

  const requestsOf = (thread: ThreadId) =>
    seen.flatMap((found) =>
      Option.contains(found.thread, thread) ? [found.request] : []
    );

  return { next, release, requestsOf } satisfies ResponseScript;
});
