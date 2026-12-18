import { existsSync } from "node:fs";
import path from "node:path";

import { ConversationEntryId } from "@cairn/domain/aggregates/Thread";
import type { ThreadId } from "@cairn/domain/Ids";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";

import { durable } from "../src/pi/Durable.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { readThreadBinding } from "../src/pi/ThreadDoc.ts";
import { READ_ONLY_REFUSAL } from "../src/tools/ApprovalGate.ts";
import { WRITE_FILE } from "../src/tools/CodingTools.ts";
import {
  permissionsOf,
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const FORK_LIMIT = testLimit(30_000);

interface SeenRequest {
  readonly texts: ReadonlyArray<string>;
  readonly sessionId: Option.Option<string>;
}

const textOf = (message: Message): string => {
  if (message.role === "system") {
    return "";
  }

  if (Predicate.isString(message.content)) {
    return message.content;
  }

  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
};

const answering = (
  seen: Array<SeenRequest>,
  answer: string
): FauxResponseStep => {
  const step: FauxResponseStep = (context, options) => {
    seen.push({
      texts: context.messages.map(textOf).filter((text) => text.length > 0),
      sessionId: Option.fromUndefinedOr(options?.sessionId),
    });

    return textTurn(answer);
  };

  return step;
};

const lastEntryOf = (entries: ReadonlyArray<EntryRecord>) =>
  Option.getOrThrow(Option.fromUndefinedOr(entries.at(-1)));

const entryIdOf = (entry: EntryRecord): ConversationEntryId =>
  ConversationEntryId.make(entry.id);

const permissionsOfThread = (pi: PiHarness["Service"], threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* pi.conversationOf(threadId);
    const binding = yield* durable(
      "read-binding",
      async (context) =>
        await readThreadBinding(pi.harness, conversationId, context)
    );

    return binding.permissions;
  });

describe("a conversation forked through the harness port", () => {
  it.effect(
    "hands the model only the entries up to the fork, under a provider session of its own",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, port } = yield* kit.current;
        const parent = thread("thr_fork_source");
        const child = thread("thr_fork_refresh");
        const seen: Array<SeenRequest> = [];

        yield* port.open(specOf(parent, kit.dir));
        kit.faux.setResponses([
          answering(seen, "one"),
          answering(seen, "two"),
          answering(seen, "three"),
        ]);

        const firstTurn = yield* runTurn(pi, parent, "req_1", "first");

        yield* runTurn(pi, parent, "req_2", "second");
        yield* port.fork(
          { threadId: parent, entryId: entryIdOf(lastEntryOf(firstTurn)) },
          specOf(child, kit.dir)
        );
        yield* runTurn(pi, child, "req_3", "third");

        const [, parentSecond, forked] = seen;

        assert.deepStrictEqual(
          [parentSecond?.texts, forked?.texts],
          [
            ["first", "one", "second"],
            ["first", "one", "third"],
          ]
        );
        assert.isTrue(Option.isSome(parentSecond?.sessionId ?? Option.none()));
        assert.isTrue(Option.isSome(forked?.sessionId ?? Option.none()));
        assert.notDeepEqual(forked?.sessionId, parentSecond?.sessionId);
      }).pipe(Effect.scoped),
    FORK_LIMIT
  );

  it.effect(
    "starts the fork on the permissions it names, not the tools the old thread allowed",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, port } = yield* kit.current;
        const parent = thread("thr_fork_allowing");
        const child = thread("thr_fork_asking");

        yield* port.open(
          specOf(parent, kit.dir, permissionsOf("approval-required", ["bash"]))
        );
        kit.faux.setResponses([textTurn("one")]);

        const firstTurn = yield* runTurn(pi, parent, "req_1", "first");

        yield* port.fork(
          { threadId: parent, entryId: entryIdOf(lastEntryOf(firstTurn)) },
          specOf(child, kit.dir, permissionsOf("approval-required"))
        );

        assert.deepStrictEqual(
          [
            yield* permissionsOfThread(pi, parent),
            yield* permissionsOfThread(pi, child),
          ],
          [
            permissionsOf("approval-required", ["bash"]),
            permissionsOf("approval-required"),
          ]
        );
      }).pipe(Effect.scoped),
    FORK_LIMIT
  );

  it.effect(
    "forks once when the same fork is asked again after a restart",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, port } = yield* kit.current;
        const parent = thread("thr_fork_before_crash");
        const child = thread("thr_fork_after_crash");

        yield* port.open(specOf(parent, kit.dir));
        kit.faux.setResponses([textTurn("one"), textTurn("two")]);

        const firstTurn = yield* runTurn(pi, parent, "req_1", "first");
        const from = {
          threadId: parent,
          entryId: entryIdOf(lastEntryOf(firstTurn)),
        };

        yield* runTurn(pi, parent, "req_2", "second");
        yield* port.fork(from, specOf(child, kit.dir));

        const before = yield* pi.conversationOf(child);
        const reopened = yield* kit.crashAndReopen;

        yield* reopened.port.fork(from, specOf(child, kit.dir));

        const after = yield* reopened.pi.conversationOf(child);
        const entries = yield* reopened.pi.readEntries(child);

        assert.strictEqual(after, before);
        assert.deepStrictEqual(
          entries
            .map((entry) => entry.kind)
            .filter((kind) => kind !== "pi.system"),
          ["cairn.user", "pi.assistant"]
        );
      }).pipe(Effect.scoped),
    FORK_LIMIT
  );

  it.effect.each([
    {
      name: "narrowed to read only",
      forked: "full-access",
      asked: "read-only",
      written: false,
    },
    {
      name: "widened from read only",
      forked: "read-only",
      asked: "full-access",
      written: true,
    },
  ] as const)(
    "runs a fork asked again after a restart under the permissions asked the second time, $name",
    ({ forked, asked, written }) =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, port } = yield* kit.current;
        const parent = thread("thr_fork_mode_source");
        const child = thread("thr_fork_mode_refresh");

        yield* port.open(specOf(parent, kit.dir));
        kit.faux.setResponses([textTurn("one")]);

        const firstTurn = yield* runTurn(pi, parent, "req_1", "first");
        const from = {
          threadId: parent,
          entryId: entryIdOf(lastEntryOf(firstTurn)),
        };

        yield* port.fork(
          from,
          specOf(child, kit.dir, permissionsOf(forked), "subagent")
        );

        const reopened = yield* kit.crashAndReopen;

        yield* reopened.port.fork(
          from,
          specOf(child, kit.dir, permissionsOf(asked), "subagent")
        );
        kit.faux.setResponses([
          toolTurn([[WRITE_FILE, { path: "forked.txt", content: "f" }]]),
          textTurn("done"),
        ]);

        const entries = yield* runTurn(reopened.pi, child, "req_2", "write");

        assert.deepStrictEqual(
          {
            permissions: yield* permissionsOfThread(reopened.pi, child),
            refused: toolResultTexts(entries).map((text) =>
              text.includes(READ_ONLY_REFUSAL)
            ),
            written: existsSync(path.join(kit.dir, "forked.txt")),
          },
          {
            permissions: permissionsOf(asked),
            refused: [!written],
            written,
          }
        );
      }).pipe(Effect.scoped),
    FORK_LIMIT
  );

  it.effect(
    "fails as a fork the thread can retry when the old thread has no conversation",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { port } = yield* kit.current;
        const child = thread("thr_fork_of_nothing");

        const failure = yield* Effect.flip(
          port.fork(
            {
              threadId: thread("thr_never_opened"),
              entryId: ConversationEntryId.make(1),
            },
            specOf(child, kit.dir)
          )
        );

        assert.deepStrictEqual(
          [failure.threadId, failure.operation],
          [child, "fork"]
        );
      }).pipe(Effect.scoped),
    FORK_LIMIT
  );
});
