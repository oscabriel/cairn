import { ThreadId } from "@cairn/domain/Ids";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Ref } from "effect";

import {
  abortBridgeSessions,
  BridgeSessions,
  providerSessionOf,
} from "../src/rim/BridgeSessions.ts";

const providerChange = (conversationId: number, sessionId: unknown) => ({
  type: "document",
  kind: "change",
  record: { kind: "pi.provider" },
  conversationId,
  value: { sessionId },
});

describe("the bridge session map", () => {
  it("reads a provider session only from a pi.provider document change", () => {
    expect([
      providerSessionOf(providerChange(4, "session-a")),
      providerSessionOf(providerChange(4, 12)),
      providerSessionOf({ ...providerChange(4, "session-a"), kind: "retire" }),
      providerSessionOf({
        ...providerChange(4, "session-a"),
        record: { kind: "pi.thread" },
      }),
      providerSessionOf({ type: "task" }),
    ]).toStrictEqual([
      Option.some({ conversationId: 4, sessionId: "session-a" }),
      Option.none(),
      Option.none(),
      Option.none(),
      Option.none(),
    ]);
  });

  it.effect(
    "aborts every bridge session a stopped thread used, once each",
    () =>
      Effect.gen(function* () {
        const sessions = yield* BridgeSessions;
        const aborted = yield* Ref.make<ReadonlyArray<string>>([]);
        const stopped = ThreadId.make("t-bridge-stopped");
        const other = ThreadId.make("t-bridge-other");

        yield* sessions.note(stopped, "session-a");
        yield* sessions.note(stopped, "session-b");
        yield* sessions.note(stopped, "session-a");
        yield* sessions.note(other, "session-c");
        yield* abortBridgeSessions(sessions, (sessionId) =>
          Ref.update(aborted, (all) => [...all, sessionId])
        )(stopped);

        expect(yield* Ref.get(aborted)).toStrictEqual([
          "session-a",
          "session-b",
        ]);
      }).pipe(Effect.provide(BridgeSessions.layer))
  );
});
