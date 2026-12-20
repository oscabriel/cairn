import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { HANDS_UPDATE_PATH } from "@cairn/domain/HandRequests";
import type { ThreadId } from "@cairn/domain/Ids";
import { runOnHand } from "@cairn/domain/RunOnHand";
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
  dropLinks,
  goOffline,
  HAND,
  handsPost,
  handWorld,
  isRunning,
  journalOf,
  killHand,
  ledgerOf,
  loseAfterCheck,
  loseJournals,
  notesOf,
  noticesOf,
  pauseLinks,
  runFolders,
  settled,
  stubLines,
  textsOf,
  threadState,
  threadWhen,
  waitingFor,
  wakeLinks,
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

const standingNow = (world: HandWorld, child: ThreadId) =>
  Effect.map(threadState(world, child), (thread) =>
    Option.getOrThrow(Option.flatMap(thread, ({ run }) => runOnHand(run)))
  );

const standingWhen = (
  world: HandWorld,
  child: ThreadId,
  what: string,
  ready: (standing: Effect.Success<ReturnType<typeof standingNow>>) => boolean
) => eventually(what, standingNow(world, child), ready);

const correctedRun = (world: HandWorld, child: ThreadId) =>
  standingWhen(world, child, "the outcome to be corrected", ({ correction }) =>
    Option.isSome(correction)
  );

const correctionNotes = (world: HandWorld) =>
  Effect.map(notesOf(world), (notes) =>
    notes.filter((text) => text.includes("a correction to an earlier"))
  );

const correctionNote = (world: HandWorld) =>
  eventually(
    "the correction note",
    correctionNotes(world),
    (notes) => notes.length > 0
  ).pipe(Effect.map((notes) => notes.join("\n")));

const endedThere = (world: HandWorld) =>
  eventually(
    "the run to end on the hand",
    Effect.sync(() =>
      runFolders(world.machine).flatMap((run) => journalOf(run))
    ),
    (lines) => lines.some(({ event }) => event.type === "ended")
  );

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
        ).toContain("Asked mac to stop");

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

        const standing = yield* standingWhen(
          world,
          child,
          "the lost link and the stop on the thread",
          ({ stop, linkLost }) =>
            stop === "requested" && Option.isSome(linkLost)
        );

        const lost = Option.getOrThrow(standing.linkLost);

        expect([
          yield* captainCalls(world, "subagent_status", {}),
          yield* captainCalls(world, "subagent_stop", { thread_id: child }),
        ]).toStrictEqual([
          expect.stringContaining("stop requested, not confirmed; link lost"),
          expect.stringMatching(
            /already requested.*not confirmed yet.*not asked again/u
          ),
        ]);
        expect({
          asked: lost.asked,
          saysWhy: lost.detail.includes("no route to host"),
          activity: Option.map(
            yield* threadState(world, child),
            ({ run }) => run.activity
          ),
          agents: agentsRunning(world).length,
          notes: yield* notesOf(world),
        }).toStrictEqual({
          asked: true,
          saysWhy: true,
          activity: Option.some("working"),
          agents: 1,
          notes: [],
        });
        yield* world.restart;
        yield* comeBack(world.machine);

        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("stopped");
        expect(yield* standingNow(world, child)).toMatchObject({
          stop: "confirmed",
          linkLost: Option.none(),
          ending: Option.some("confirmed"),
        });
        expect(agentsRunning(world)).toHaveLength(0);
      }),
    LIMIT
  );
});

describe("a link that goes quiet", () => {
  it.live(
    "shows the link as lost after a second failed try, and not for one that drops and comes back",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: {
            retryBase: Duration.millis(400),
            retryCap: Duration.seconds(60),
          },
        });
        const child = yield* assign(world, WORKING);

        yield* firstMessage(world, child);
        yield* dropLinks(world.machine);
        yield* eventually(
          "the hand to be followed again",
          Effect.sync(() => readdirSync(world.machine.links).length),
          (links) => links > 2
        );
        yield* Effect.sleep(Duration.millis(300));

        const afterBlip = yield* standingNow(world, child);

        yield* goOffline(world.machine);

        const gone = yield* standingWhen(
          world,
          child,
          "the lost link",
          ({ linkLost }) => Option.isSome(linkLost)
        ).pipe(Effect.timeout(Duration.seconds(10)));

        expect(afterBlip.linkLost).toStrictEqual(Option.none());
        expect(Option.getOrThrow(gone.linkLost).detail).toContain(
          "no route to host"
        );
        expect((yield* noticesOf(world, child)).length).toBeLessThanOrEqual(1);
      }),
    LIMIT
  );

  it.live(
    "shows the link as lost once the hand is unheard for long enough, while a try still hangs",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { notice: Duration.seconds(6) },
        });
        const child = yield* assign(world, WORKING);

        yield* firstMessage(world, child);
        yield* pauseLinks(world.machine);

        const silent = yield* standingWhen(
          world,
          child,
          "the silence to show",
          ({ linkLost }) => Option.isSome(linkLost)
        ).pipe(Effect.timeout(Duration.seconds(15)));

        yield* wakeLinks(world.machine);

        const heard = yield* standingWhen(
          world,
          child,
          "the hand to be heard again",
          ({ linkLost }) => Option.isNone(linkLost)
        );

        expect(Option.getOrThrow(silent.linkLost).detail).toContain(
          "nothing was heard from it for 6s"
        );
        expect(heard.ending).toStrictEqual(Option.none());
        expect(agentsRunning(world)).toHaveLength(1);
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
    "clears a lost link once the hand is heard again, and goes on with the run",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, WORKING);

        yield* firstMessage(world, child);
        yield* goOffline(world.machine);
        yield* standingWhen(world, child, "the lost link", ({ linkLost }) =>
          Option.isSome(linkLost)
        );
        yield* comeBack(world.machine);

        const standing = yield* standingWhen(
          world,
          child,
          "the link to be found",
          ({ linkLost }) => Option.isNone(linkLost)
        );

        expect(standing).toMatchObject({
          stop: "none",
          ending: Option.none(),
        });
        expect(yield* notesOf(world)).toHaveLength(0);
      }),
    LIMIT
  );

  it.live(
    "gives up on a hand that stays away, stops what is left when it returns and corrects the outcome",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { lost: Duration.seconds(3) },
        });
        const child = yield* assign(world, WORKING);

        const title =
          "The MacBook Pro on the desk by the window, the long one there";

        yield* firstMessage(world, child);
        yield* handsPost(world, HANDS_UPDATE_PATH, { name: HAND, title });
        yield* goOffline(world.machine);

        const note = yield* expectUnknown(world, child);
        const recorded = Option.flatMap(
          yield* threadState(world, child),
          ({ run }) => run.errorDetail
        );

        expect([note, Option.getOrThrow(recorded)]).toStrictEqual([
          expect.stringContaining(
            `${title} (mac) has not answered for too long`
          ),
          expect.stringContaining(
            "to the transcript and corrects this outcome."
          ),
        ]);
        expect(agentsRunning(world)).toHaveLength(1);
        yield* comeBack(world.machine);
        yield* agentsGone(world);

        const notices = yield* eventually(
          "what the hand says on its return",
          noticesOf(world, child),
          (texts) => texts.some((text) => text.includes("is back and says"))
        );

        expect(notices.join("\n")).toContain("The run stopped");
        yield* correctedRun(world, child);
        yield* threadWhen(
          world,
          child,
          "the thread to be stopped",
          ({ run }) =>
            run.activity === "stopped" && Option.isNone(run.errorClass)
        );
        expect(yield* correctionNote(world)).toContain(
          "What really happened: stopped"
        );
        expect(yield* notesOf(world)).toHaveLength(2);
      }),
    LIMIT
  );

  it.live(
    "corrects an unknown outcome to what finished while the hand was away, once, across a restart",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { lost: Duration.seconds(2) },
        });
        const child = yield* assign(world, [
          "stub say working",
          "stub wait 4000",
          "stub free echo made > made.txt",
          "stub say all done",
        ]);

        yield* firstMessage(world, child);
        yield* goOffline(world.machine);
        yield* expectUnknown(world, child);
        expect(yield* standingNow(world, child)).toMatchObject({
          ending: Option.some("unknown"),
          leftover: true,
        });
        yield* endedThere(world);
        yield* comeBack(world.machine);

        const standing = yield* correctedRun(world, child);
        const note = yield* correctionNote(world);

        expect(Option.getOrThrow(standing.correction).was).toMatchObject({
          outcome: "failed",
          errorClass: Option.some("unknown"),
          ending: "unknown",
        });

        for (const phrase of [
          "Told before: outcome unknown",
          "What really happened: completed",
          "all done",
          "made.txt",
        ]) {
          expect(note).toContain(phrase);
        }

        yield* world.restart;

        const status = yield* captainCalls(world, "subagent_status", {
          thread_id: child,
        });

        expect(status).toContain("first recorded as outcome unknown");
        yield* captainCalls(world, "subagent_send", {
          thread_id: child,
          message: "stub say again",
        });
        yield* settled(world, child, "hand-run-2");
        expect(yield* correctionNotes(world)).toHaveLength(1);
        expect(stubLines(world.machine, "turn")).toHaveLength(2);
      }),
    LIMIT
  );

  it.live(
    "corrects an unknown outcome to a failure with its own class",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { lost: Duration.seconds(2) },
        });
        const child = yield* assign(world, [
          "stub say working",
          "stub wait 4000",
          "stub fail usage limit reached",
        ]);

        yield* firstMessage(world, child);
        yield* goOffline(world.machine);
        yield* expectUnknown(world, child);
        yield* endedThere(world);
        yield* comeBack(world.machine);
        yield* correctedRun(world, child);

        const thread = Option.getOrThrow(yield* threadState(world, child));

        expect([
          thread.run.activity,
          Option.getOrNull(thread.run.errorClass),
        ]).toStrictEqual(["failed", "usage_limit"]);
        expect(yield* correctionNote(world)).toContain(
          "What really happened: failed (usage_limit)"
        );
      }),
    LIMIT
  );

  it.live(
    "keeps an outcome unknown, and sends no second note, when the hand returns with no whole record",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { lost: Duration.seconds(2) },
        });
        const child = yield* assign(world, WORKING);

        yield* firstMessage(world, child);
        yield* goOffline(world.machine);
        yield* expectUnknown(world, child);
        yield* killHand(world.machine);
        yield* loseJournals(world.machine);
        yield* comeBack(world.machine);

        const standing = yield* standingWhen(
          world,
          child,
          "the hand to confirm nothing is left",
          ({ leftover }) => !leftover
        );

        expect(standing).toMatchObject({
          ending: Option.some("unknown"),
          correction: Option.none(),
        });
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

        yield* loseAfterCheck(world.machine);

        const child = yield* assign(world, WORKING);
        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("failed");
        expect(Option.getOrNull(thread.run.errorClass)).toBe("transport_error");
        expect(yield* standingNow(world, child)).toMatchObject({
          ending: Option.some("never_started"),
          leftover: false,
        });
        expect(yield* noteFor(world)).toContain("Outcome: nothing was started");
        yield* comeBack(world.machine);
        yield* Effect.sleep(Duration.seconds(2));
        expect(stubLines(world.machine)).toHaveLength(0);
      }),
    LIMIT
  );
});
