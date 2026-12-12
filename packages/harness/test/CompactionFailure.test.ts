import { ModelSpec } from "@cairn/domain/Types";
import { fauxProvider } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  COMPACTION_FAILURE_ENTRY_KIND,
  NOTICE_ENTRY_KIND,
  projectEntry,
} from "../src/transcript/TranscriptProjection.ts";
import {
  request,
  runTurn,
  settle,
  specOf,
  startKit,
  textTurn,
  thread,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const NO_RETRY = {
  compaction: { keepRecentTokens: 1 },
  retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
};

const failureOf = (entries: ReadonlyArray<EntryRecord>) =>
  entries.findIndex((entry) => entry.kind === COMPACTION_FAILURE_ENTRY_KIND);

const projectedFailure = (entries: ReadonlyArray<EntryRecord>) => {
  const at = failureOf(entries);
  const entry = entries[at];

  return entry === undefined
    ? Option.none()
    : Option.map(projectEntry(entry, at), (item) => ({
        role: item.role,
        data: item.data,
      }));
};

describe("a compaction that fails", () => {
  it.effect(
    "leaves a compaction row in the transcript that carries its error",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ settings: NO_RETRY });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_compact_failed");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([textTurn("first"), textTurn("second")]);
        yield* runTurn(pi, threadId, "req_1", "hello");
        yield* runTurn(pi, threadId, "req_2", "hello again");

        const started = yield* pi.requestCompaction(
          threadId,
          Option.none(),
          request("req_compact_fails")
        );
        const entries = yield* settle(
          pi.readEntries(threadId),
          (found) => failureOf(found) !== -1
        );
        const failure = projectedFailure(entries);

        assert.isTrue(started);
        assert.isTrue(Option.isSome(failure));

        if (Option.isSome(failure)) {
          assert.strictEqual(failure.value.role, "compaction");
          assert.match(
            JSON.stringify(failure.value.data),
            /"error":"Summarization failed: /u
          );
        }

        assert.isFalse(entries.some((entry) => entry.kind === "pi.compaction"));
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "writes nothing extra when the compaction succeeds",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({ settings: NO_RETRY });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_compact_done");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([
          textTurn("first"),
          textTurn("second"),
          textTurn("The user said hello twice."),
        ]);
        yield* runTurn(pi, threadId, "req_1", "hello");
        yield* runTurn(pi, threadId, "req_2", "hello again");
        yield* pi.requestCompaction(
          threadId,
          Option.none(),
          request("req_compact_done")
        );

        const entries = yield* settle(pi.readEntries(threadId), (found) =>
          found.some((entry) => entry.kind === "pi.compaction")
        );
        const projected = entries.flatMap((entry, offset) =>
          Option.toArray(projectEntry(entry, offset))
        );

        assert.deepStrictEqual(
          projected
            .filter((item) => item.role === "compaction")
            .map((item) => item.kind),
          ["pi.compaction"]
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "leaves the failure row, and no notice, when an idle compaction fails",
    () =>
      Effect.gen(function* () {
        const faux = fauxProvider({ provider: "claude-bridge" });
        const kit = yield* startKit({ faux, settings: NO_RETRY });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_idle_compact_failed");

        yield* pi.createConversation({
          ...specOf(threadId, kit.dir),
          model: Option.some(ModelSpec.make("claude-bridge/faux-1")),
        });
        faux.setResponses([textTurn("first"), textTurn("second")]);
        yield* runTurn(pi, threadId, "req_1", "hello");
        yield* runTurn(pi, threadId, "req_2", "hello again");

        const outcome = yield* pi.compactIdle(threadId, 1);
        const entries = yield* settle(
          pi.readEntries(threadId),
          (found) => failureOf(found) !== -1
        );

        assert.deepStrictEqual(
          {
            started: outcome._tag,
            failures: entries.filter(
              (entry) => entry.kind === COMPACTION_FAILURE_ENTRY_KIND
            ).length,
            notices: entries.filter((entry) => entry.kind === NOTICE_ENTRY_KIND)
              .length,
          },
          { started: "Started", failures: 1, notices: 0 }
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );
});
