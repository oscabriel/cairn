import { DateTime, Effect, Layer, Option, Predicate, Stream } from "effect";

import { HarnessSeam } from "../brain/HarnessSeam.ts";
import type { HarnessEvent } from "../brain/HarnessSeam.ts";
import { CodexAccess } from "../models/CodexAccess.ts";
import { CodexUsage } from "./CodexUsage.ts";

export const codexLimitOf = (
  event: HarnessEvent
): Option.Option<Option.Option<number>> => {
  if (!Predicate.isTagged(event, "RunTerminal")) {
    return Option.none();
  }

  if (event.status !== "failed") {
    return Option.none();
  }

  return Option.flatMap(event.failure, (failure) =>
    failure.class === "usage_limit" && Option.contains(failure.plan, "codex")
      ? Option.some(Option.map(failure.resetAt, DateTime.toEpochMillis))
      : Option.none()
  );
};

export const CodexSignals: Layer.Layer<
  never,
  never,
  HarnessSeam | CodexUsage | CodexAccess
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const harness = yield* HarnessSeam;
    const usage = yield* CodexUsage;
    const access = yield* CodexAccess;

    const account = access.credential.pipe(
      Effect.map(Option.map((credential) => credential.accountId)),
      Effect.catchTag("CodexAccessError", (failure) =>
        Effect.logWarning("the Codex login was not read for a refusal").pipe(
          Effect.annotateLogs({
            event: "codex_limit_account_unread",
            reason: failure.reason,
          }),
          Effect.as(Option.none<string>())
        )
      )
    );

    yield* harness.events.pipe(
      Stream.map(codexLimitOf),
      Stream.filter(Option.isSome),
      Stream.runForEach((limit) =>
        Effect.gen(function* () {
          yield* usage.observeLimit(limit.value, yield* account);
        })
      ),
      Effect.forkScoped({ startImmediately: true })
    );
  })
);
