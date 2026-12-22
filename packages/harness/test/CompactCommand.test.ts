import { writeFileSync } from "node:fs";
import path from "node:path";

import { ModelSpec } from "@cairn/domain/Types";
import type { SlashCommand } from "@cairn/domain/wire/ThreadRequests";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxProvider } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { LiveDoc } from "@earendil-works/pi-durable";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Duration, Effect, Option } from "effect";

import {
  COMPACT_COMMAND,
  compactRequestOf,
  withBuiltins,
} from "../src/context/SlashCommands.ts";
import {
  IDLE_COMPACTION_LEAD,
  IDLE_COMPACTION_MIN_TOKENS,
  idleCompactionWindowOf,
} from "../src/pi/IdleCompaction.ts";
import { piConversationId, piEntryId } from "../src/pi/PiIds.ts";
import { BASH } from "../src/tools/CodingTools.ts";
import { NOTICE_ENTRY_KIND } from "../src/transcript/TranscriptProjection.ts";
import {
  permissionsOf,
  request,
  runTurn,
  settle,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const REQUESTED_AT = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-01T10:00:00.000Z")
);

const WATER: SlashCommand = {
  kind: "template",
  name: "water",
  description: "Water the beds",
  argumentHint: Option.none(),
};

const OWN_COMPACT: SlashCommand = {
  kind: "template",
  name: "compact",
  description: "A template that shares the built-in's name",
  argumentHint: Option.none(),
};

const answerOf = (
  provider: string,
  usage: Partial<AssistantMessage["usage"]>
): AssistantMessage => ({
  ...textTurn("Done."),
  provider,
  timestamp: REQUESTED_AT,
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    ...usage,
  },
});

const CONVERSATION = Option.getOrThrow(piConversationId(1));

const entryIdOf = (id: number) => Option.getOrThrow(piEntryId(id));

const entryOf = (id: number, message: AssistantMessage): EntryRecord => ({
  id: entryIdOf(id),
  conversationId: CONVERSATION,
  kind: "pi.assistant",
  model: [message],
});

const endOf = (lifetime: Duration.Duration) =>
  DateTime.addDuration(DateTime.makeUnsafe(REQUESTED_AT), lifetime);

const LARGE_READ = { cacheRead: 230_000, output: 2000 };

describe("the /compact command", () => {
  it("reads /compact and its instructions, and nothing else", () => {
    assert.deepStrictEqual(
      [
        "/compact",
        "  /compact  ",
        "/COMPACT keep the test names",
        "/compact\nkeep the test names\nand the plan",
        "/compacted",
        "please /compact",
        "/water",
      ].map(compactRequestOf),
      [
        Option.some(Option.none()),
        Option.some(Option.none()),
        Option.some(Option.some("keep the test names")),
        Option.some(Option.some("keep the test names\nand the plan")),
        Option.none(),
        Option.none(),
        Option.none(),
      ]
    );
  });

  it("lists compact first as a built-in and lets it shadow a template of the same name", () => {
    assert.deepStrictEqual(withBuiltins([WATER, OWN_COMPACT]), [
      COMPACT_COMMAND,
      WATER,
    ]);
  });

  it.effect(
    "starts one compaction for a request id however often it is sent",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({
          settings: { compaction: { keepRecentTokens: 1 } },
        });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_compact_resent");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([
          textTurn("first"),
          textTurn("second"),
          textTurn("The user said hello twice."),
          textTurn("A second summary nobody asked for."),
        ]);
        yield* runTurn(pi, threadId, "req_1", "hello");
        yield* runTurn(pi, threadId, "req_2", "hello again");

        const sent = request("req_compact_once");
        const first = yield* pi.requestCompaction(
          threadId,
          Option.none(),
          sent
        );
        const again = yield* pi.requestCompaction(
          threadId,
          Option.none(),
          sent
        );

        assert.deepStrictEqual([first, again], [true, false]);
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "offers compact first in a thread's commands",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_compact_listed");

        yield* pi.createConversation(specOf(threadId, kit.dir));

        const listed = yield* pi.listCommands(threadId);

        assert.deepStrictEqual(
          listed.map((command) => [command.kind, command.name]),
          [["builtin", "compact"]]
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );
});

describe("idle compaction's window", () => {
  it("ends when the last bridge request's prompt cache expires and opens two minutes before", () => {
    const hour = idleCompactionWindowOf(
      [
        entryOf(
          1,
          answerOf("claude-bridge", {
            ...LARGE_READ,
            cacheWrite: 4000,
            cacheWrite1h: 4000,
          })
        ),
      ],
      IDLE_COMPACTION_MIN_TOKENS
    );
    const fiveMinutes = idleCompactionWindowOf(
      [
        entryOf(
          1,
          answerOf("claude-bridge", { ...LARGE_READ, cacheWrite: 4000 })
        ),
      ],
      IDLE_COMPACTION_MIN_TOKENS
    );

    assert.deepStrictEqual(
      [hour, fiveMinutes],
      [
        Option.some({
          usedTokens: 236_000,
          startsAt: DateTime.subtractDuration(
            endOf(Duration.hours(1)),
            IDLE_COMPACTION_LEAD
          ),
          endsAt: endOf(Duration.hours(1)),
        }),
        Option.some({
          usedTokens: 236_000,
          startsAt: DateTime.subtractDuration(
            endOf(Duration.minutes(5)),
            IDLE_COMPACTION_LEAD
          ),
          endsAt: endOf(Duration.minutes(5)),
        }),
      ]
    );
  });

  it("has no window under the token floor, off the bridge, for a fully cached read, or after a compaction", () => {
    const written = { ...LARGE_READ, cacheWrite: 4000 };

    assert.deepStrictEqual(
      [
        [
          entryOf(
            1,
            answerOf("claude-bridge", { cacheRead: 150_000, cacheWrite: 4000 })
          ),
        ],
        [entryOf(1, answerOf("anthropic", written))],
        [entryOf(1, answerOf("claude-bridge", LARGE_READ))],
        [
          entryOf(1, answerOf("claude-bridge", written)),
          {
            ...entryOf(2, textTurn("summary")),
            kind: "pi.compaction",
            head: entryIdOf(2),
          },
        ],
      ].map((entries) =>
        idleCompactionWindowOf(entries, IDLE_COMPACTION_MIN_TOKENS)
      ),
      [Option.none(), Option.none(), Option.none(), Option.none()]
    );
  });
});

describe("compacting an idle thread", () => {
  it.effect(
    "does nothing to a thread whose context is under the floor",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_idle_small");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([textTurn("first"), textTurn("second")]);
        yield* runTurn(pi, threadId, "req_1", "hello");

        const before = yield* pi.readEntries(threadId);
        const outcome = yield* pi.compactIdle(
          threadId,
          IDLE_COMPACTION_MIN_TOKENS
        );
        const after = yield* pi.readEntries(threadId);

        assert.deepStrictEqual(
          { outcome, entries: after.map((entry) => entry.kind) },
          {
            outcome: { _tag: "Skipped", reason: "no_window" },
            entries: before.map((entry) => entry.kind),
          }
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "compacts a large idle bridge thread and says in the transcript that the brain did it",
    () =>
      Effect.gen(function* () {
        const faux = fauxProvider({ provider: "claude-bridge" });
        const kit = yield* startKit({
          faux,
          settings: { compaction: { keepRecentTokens: 1 } },
        });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_idle_large");

        yield* pi.createConversation({
          ...specOf(threadId, kit.dir),
          model: Option.some(ModelSpec.make("claude-bridge/faux-1")),
        });
        faux.setResponses([
          textTurn("first"),
          textTurn("second"),
          textTurn("The user said hello twice."),
        ]);
        yield* runTurn(pi, threadId, "req_1", "hello");
        yield* runTurn(pi, threadId, "req_2", "hello again");

        const outcome = yield* pi.compactIdle(threadId, 1);
        const entries = yield* settle(pi.readEntries(threadId), (found) =>
          found.some((entry) => entry.kind === NOTICE_ENTRY_KIND)
        );

        assert.deepStrictEqual(
          {
            started: outcome._tag,
            kinds: entries
              .filter(
                (entry) =>
                  entry.kind === NOTICE_ENTRY_KIND ||
                  entry.kind === "pi.compaction"
              )
              .map((entry) => entry.kind),
            notices: entries
              .filter((entry) => entry.kind === NOTICE_ENTRY_KIND)
              .map((entry) => entry.data),
          },
          {
            started: "Started",
            kinds: ["pi.compaction", NOTICE_ENTRY_KIND],
            notices: [
              {
                reason: "idle_compaction",
                text: "The brain compacted this idle thread before its prompt cache expired, so the next message reads a short summary instead of the whole conversation uncached.",
              },
            ],
          }
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "writes no notice when the idle compaction fails",
    () =>
      Effect.gen(function* () {
        const faux = fauxProvider({ provider: "claude-bridge" });
        const kit = yield* startKit({
          faux,
          settings: {
            compaction: { keepRecentTokens: 1 },
            retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
          },
        });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_idle_failed");

        const conversationId = yield* pi.createConversation({
          ...specOf(threadId, kit.dir),
          model: Option.some(ModelSpec.make("claude-bridge/faux-1")),
        });
        faux.setResponses([textTurn("first"), textTurn("second")]);
        yield* runTurn(pi, threadId, "req_1", "hello");
        yield* runTurn(pi, threadId, "req_2", "hello again");

        const outcome = yield* pi.compactIdle(threadId, 1);
        const live = yield* settle(
          Effect.promise(
            async () =>
              await pi.harness.snapshot(
                LiveDoc,
                conversationId,
                BACKGROUND_CONTEXT
              )
          ),
          (found) => found?.compactionFailure !== undefined
        );
        const entries = yield* pi.readEntries(threadId);

        assert.deepStrictEqual(
          {
            started: outcome._tag,
            failed: live?.compactionFailure !== undefined,
            notices: entries.filter((entry) => entry.kind === NOTICE_ENTRY_KIND)
              .length,
          },
          { started: "Started", failed: true, notices: 0 }
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "leaves a thread alone while one of its background commands runs",
    () =>
      Effect.gen(function* () {
        const faux = fauxProvider({ provider: "claude-bridge" });
        const kit = yield* startKit({
          faux,
          settings: { compaction: { keepRecentTokens: 1 } },
        });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_idle_background");
        const gate = path.join(kit.dir, "gate");

        yield* pi.createConversation({
          ...specOf(threadId, kit.dir, permissionsOf("full-access"), "scratch"),
          model: Option.some(ModelSpec.make("claude-bridge/faux-1")),
        });
        faux.setResponses([
          toolTurn([
            [
              BASH,
              {
                command: `while [ ! -e ${JSON.stringify(gate)} ]; do sleep 0.05; done`,
                background: true,
              },
            ],
          ]),
          textTurn("It runs in the background."),
          textTurn("It ended."),
          textTurn("It ended."),
        ]);
        yield* runTurn(pi, threadId, "req_1", "start the watcher");

        const outcome = yield* pi.compactIdle(threadId, 1);

        yield* Effect.sync(() => {
          writeFileSync(gate, "");
        });

        assert.deepStrictEqual(outcome, { _tag: "Skipped", reason: "busy" });
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );
});
