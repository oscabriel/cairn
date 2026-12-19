import { existsSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Option } from "effect";

import { eventually } from "./EndToEndKit.ts";
import {
  answer,
  approvalNow,
  assign,
  beUnsure,
  captainCalls,
  comeBack,
  goOffline,
  handWorld,
  isRunning,
  killHand,
  ledgerOf,
  loseJournals,
  notesOf,
  noticesOf,
  settled,
  stubLines,
  textsOf,
  threadState,
  threadWhen,
  waitingFor,
} from "./HandKit.ts";
import type { HandWorld } from "./HandKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(120_000);

const agentsRunning = (world: HandWorld) =>
  stubLines(world.machine, "launched").filter(({ pid }) => isRunning(pid));

const agentsGone = (world: HandWorld) =>
  eventually(
    "the agent to be gone",
    Effect.sync(() => agentsRunning(world)),
    (running) => running.length === 0
  );

const firstMessage = (world: HandWorld, child: ThreadId) =>
  eventually("the agent's first message", textsOf(world, child), (entries) =>
    entries.some(
      ({ kind, text }) => kind === "pi.assistant" && text === "working"
    )
  );

const noteFor = (world: HandWorld) =>
  eventually(
    "the settlement note",
    notesOf(world),
    (found) => found.length > 0
  ).pipe(Effect.map((found) => found.join("\n")));

const expectUnknown = Effect.fnUntraced(function* (
  world: HandWorld,
  child: ThreadId
) {
  const thread = yield* settled(world, child);
  const note = yield* noteFor(world);

  expect(thread.run.activity).toBe("failed");
  expect(Option.getOrNull(thread.run.errorClass)).toBe("unknown");
  expect(note).toContain("Outcome unknown.");
  expect(stubLines(world.machine, "turn")).toHaveLength(1);

  return note;
});

const WORKING = ["stub say working", "stub wait 60000", "stub say late"];

describe("stopping a run on a hand", () => {
  it.live(
    "settles as stopped once the hand says no known process of it remains",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub say working",
          "stub leave 300",
          "stub free echo $$ > shell.pid; exec sleep 300",
        ]);

        yield* firstMessage(world, child);
        yield* eventually(
          "the long command",
          Effect.sync(() => stubLines(world.machine, "ran")),
          (ran) => ran.length > 0
        );

        const [left] = stubLines(world.machine, "left");

        expect(isRunning(left?.child ?? 0)).toBeTruthy();
        expect(
          yield* captainCalls(world, "subagent_stop", { thread_id: child })
        ).toContain("Asked the hand mac to stop");

        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("stopped");
        expect([
          ...agentsRunning(world),
          ...(isRunning(left?.child ?? 0) ? [left] : []),
        ]).toStrictEqual([]);
        expect((yield* noticesOf(world, child)).join("\n")).toContain(
          "No known process of this run remains."
        );
      }),
    LIMIT
  );

  it.live(
    "shows a stop as asked for and not confirmed while the hand cannot be reached",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, WORKING);

        yield* firstMessage(world, child);
        yield* goOffline(world.machine);
        yield* captainCalls(world, "subagent_stop", { thread_id: child });
        yield* eventually(
          "the notice that the stop is not confirmed",
          noticesOf(world, child),
          (texts) =>
            texts.some((text) => text.includes("asked for but not confirmed"))
        );
        expect(
          Option.map(
            yield* threadState(world, child),
            (thread) => thread.run.activity
          )
        ).toStrictEqual(Option.some("working"));
        expect(agentsRunning(world)).toHaveLength(1);
        expect(yield* notesOf(world)).toHaveLength(0);
        yield* world.restart;
        yield* comeBack(world.machine);

        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("stopped");
        expect(agentsRunning(world)).toHaveLength(0);
      }),
    LIMIT
  );
});

describe("losing a hand", () => {
  it.live(
    "says the outcome is unknown when the hand's program dies during a run",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, WORKING);

        yield* firstMessage(world, child);
        yield* killHand(world.machine);
        yield* expectUnknown(world, child);
        yield* agentsGone(world);
        yield* captainCalls(world, "subagent_send", {
          thread_id: child,
          message: "stub say look around",
        });

        const second = yield* settled(world, child, "hand-run-2");

        expect(second.run.activity).toBe("idle");
        expect(
          stubLines(world.machine, "turn").map(({ text }) => text)
        ).toStrictEqual([WORKING.join("\n"), "stub say look around"]);
      }),
    LIMIT
  );

  it.live(
    "withdraws a waiting request when the hand's program dies, and never runs its command",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub run touch ran.txt",
          "stub say late",
        ]);
        const waiting = yield* waitingFor(world, child, "touch ran.txt");

        yield* killHand(world.machine);
        yield* expectUnknown(world, child);

        const approval = yield* eventually(
          "the request to be withdrawn",
          approvalNow(world, waiting.approvalId),
          (found) => found._tag === "Requested" && found.status !== "pending"
        );

        expect(approval).toMatchObject({ status: "cancelled" });
        expect(
          existsSync(path.join(world.machine.work, "ran.txt"))
        ).toBeFalsy();
      }),
    LIMIT
  );

  it.live(
    "says the outcome is unknown, and starts nothing again, when the hand has no record of the run",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, WORKING);

        yield* firstMessage(world, child);
        yield* goOffline(world.machine);
        yield* killHand(world.machine);
        yield* loseJournals(world.machine);
        yield* world.restart;
        yield* comeBack(world.machine);
        expect(yield* expectUnknown(world, child)).toContain(
          "has no whole record of this run"
        );
      }),
    LIMIT
  );

  it.live(
    "keeps an unknown ending unconfirmed until the hand has ended all that is left",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, WORKING);
        const confirmed = Effect.gen(function* () {
          const ledger = yield* ledgerOf(world);
          const { runs } = yield* ledger.threadOf(child);

          return runs.map((run) => run.confirmed);
        }).pipe(Effect.scoped);

        yield* firstMessage(world, child);
        yield* goOffline(world.machine);
        yield* beUnsure(world.machine, true);
        yield* comeBack(world.machine);
        expect(yield* expectUnknown(world, child)).toContain(
          "could not end all that is left of it"
        );
        expect(yield* confirmed).toStrictEqual([false]);
        yield* goOffline(world.machine);
        yield* beUnsure(world.machine, false);
        yield* comeBack(world.machine);
        yield* agentsGone(world);
        yield* eventually(
          "the hand to confirm the end",
          confirmed,
          ([first]) => first === true
        );
      }),
    LIMIT
  );

  it.live(
    "ends a run whose journal is taken away under it",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub say working",
          "stub wait 1000",
          "stub say late",
          "stub wait 60000",
        ]);

        yield* firstMessage(world, child);
        yield* loseJournals(world.machine);
        yield* expectUnknown(world, child);
        yield* agentsGone(world);
      }),
    LIMIT
  );

  it.live(
    "gives up on a hand that stays away, and stops what is left when it returns",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { lost: Duration.seconds(3) },
        });
        const child = yield* assign(world, WORKING);

        yield* firstMessage(world, child);
        yield* goOffline(world.machine);
        expect(yield* expectUnknown(world, child)).toContain(
          "has not answered for too long"
        );
        expect(agentsRunning(world)).toHaveLength(1);
        yield* comeBack(world.machine);
        yield* agentsGone(world);

        const notices = yield* eventually(
          "what the hand says on its return",
          noticesOf(world, child),
          (texts) => texts.some((text) => text.includes("is back and says"))
        );

        expect(notices.join("\n")).toContain("The run stopped");
        yield* threadWhen(
          world,
          child,
          "the outcome to stay unknown",
          (thread) => Option.contains(thread.run.errorClass, "unknown")
        );
        expect(yield* notesOf(world)).toHaveLength(1);
      }),
    LIMIT
  );

  it.live(
    "takes no answer for a command once its run is given up on",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { lost: Duration.seconds(3) },
        });
        const child = yield* assign(world, ["stub run touch ran.txt"]);
        const waiting = yield* waitingFor(world, child, "touch ran.txt");

        yield* goOffline(world.machine);
        yield* expectUnknown(world, child);
        yield* Effect.exit(answer(world, child, waiting, "accept_once"));
        yield* comeBack(world.machine);
        yield* agentsGone(world);
        expect(
          existsSync(path.join(world.machine.work, "ran.txt"))
        ).toBeFalsy();
      }),
    LIMIT
  );

  it.live(
    "says plainly that nothing started on a hand it never reached",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { unstarted: Duration.seconds(2) },
        });

        yield* goOffline(world.machine);

        const child = yield* assign(world, WORKING);
        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("failed");
        expect(Option.getOrNull(thread.run.errorClass)).toBe("transport_error");
        expect(yield* noteFor(world)).toContain("nothing was started there");
        yield* comeBack(world.machine);
        yield* Effect.sleep(Duration.seconds(2));
        expect(stubLines(world.machine)).toHaveLength(0);
      }),
    LIMIT
  );
});
