import { RequestId } from "@cairn/domain/Ports";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Option } from "effect";

import { eventually } from "./EndToEndKit.ts";
import {
  assign,
  captainCalls,
  comeBack,
  dropLinks,
  HAND,
  handWorld,
  journalOf,
  ledgerOf,
  loseAfterCheck,
  notesOf,
  pauseLinks,
  repeatJournalLine,
  runFolders,
  settled,
  stubLines,
  textsOf,
  threadWhen,
} from "./HandKit.ts";
import type { HandWorld } from "./HandKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(120_000);

const said = (world: HandWorld, child: Parameters<typeof textsOf>[1]) =>
  Effect.map(textsOf(world, child), (entries) =>
    entries
      .filter(({ kind }) => kind === "pi.assistant")
      .map(({ text }) => text)
      .filter((text) => !text.startsWith("hand_"))
  );

const turnTexts = (world: HandWorld) =>
  stubLines(world.machine, "turn").map(({ text }) => text);

const sessions = (world: HandWorld) =>
  stubLines(world.machine, "turn").map(({ session }) => session);

const follow = (world: HandWorld, child: string, message: string) =>
  captainCalls(world, "subagent_send", { thread_id: child, message });

describe("a thread on a hand", () => {
  it.live(
    "runs its brief once and returns its last message, its diff and where it ran",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub say Starting",
          "stub free echo made > made.txt; echo written",
          "stub say All done",
        ]);
        const thread = yield* settled(world, child);
        const notes = yield* eventually(
          "the settlement note",
          notesOf(world),
          (found) => found.length > 0
        );
        const entries = yield* textsOf(world, child);

        expect({
          activity: thread.run.activity,
          model: thread.model,
          turns: stubLines(world.machine, "turn").length,
          notes: notes.length,
        }).toStrictEqual({
          activity: "idle",
          model: Option.none(),
          turns: 1,
          notes: 1,
        });
        expect(entries).toMatchObject([
          { kind: "pi.user" },
          { kind: "pi.assistant", text: "Starting" },
          { kind: "pi.assistant" },
          { kind: "pi.tool-result", text: "written\n[exit code 0]" },
          { kind: "pi.assistant", text: "All done" },
          { kind: "cairn.notice" },
        ]);
        expect(entries[5]?.text).toContain("made.txt");
        expect(notes[0]).toContain(
          `${world.machine.work} on ${HAND}, not on this brain`
        );
        expect(notes[0]).toMatch(/All done[^]*\+made/u);
      }),
    LIMIT
  );

  it.live(
    "starts one agent and shows each step once, however often the connection and the brain go",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const steps = Array.from({ length: 12 }, (_, index) => `step ${index}`);
        const child = yield* assign(
          world,
          steps.flatMap((step) => [`stub say ${step}`, "stub wait 1500"])
        );

        yield* Effect.forEach(
          [1, 2, 3, 4, 5],
          (heard) =>
            Effect.gen(function* () {
              yield* eventually(
                `${String(heard)} steps`,
                said(world, child),
                (texts) => texts.length >= heard
              );
              yield* heard % 2 === 0 ? dropLinks(world.machine) : world.restart;
            }),
          { discard: true }
        );

        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("idle");
        expect(yield* said(world, child)).toStrictEqual(steps);
        expect(stubLines(world.machine, "turn")).toHaveLength(1);
        expect(runFolders(world.machine)).toHaveLength(1);
        expect(
          yield* eventually(
            "the settlement note",
            notesOf(world),
            (found) => found.length > 0
          )
        ).toHaveLength(1);
      }),
    LIMIT
  );

  it.live(
    "gives up on a connection that says nothing and catches up over a new one",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({ quiet: Duration.seconds(8) });
        const child = yield* assign(world, [
          "stub say before",
          "stub wait 4000",
          "stub say after",
        ]);

        yield* eventually(
          "the first message",
          said(world, child),
          (texts) => texts.length > 0
        );
        yield* pauseLinks(world.machine);

        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("idle");
        expect(yield* said(world, child)).toStrictEqual(["before", "after"]);
        expect(stubLines(world.machine, "turn")).toHaveLength(1);
      }),
    LIMIT
  );

  it.live(
    "takes a journal line it was given before only once",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub say one",
          "stub say two",
          "stub wait 4000",
          "stub say three",
        ]);

        yield* eventually(
          "two messages",
          said(world, child),
          (texts) => texts.length > 1
        );

        const [folder = ""] = runFolders(world.machine);
        const line = journalOf(folder).find(
          ({ event }) => event.type === "message"
        );

        repeatJournalLine(folder, line?.seq ?? 0);
        yield* settled(world, child);

        expect(yield* said(world, child)).toStrictEqual([
          "one",
          "two",
          "three",
        ]);
      }),
    LIMIT
  );

  it.live(
    "admits a message sent twice under one request as one run",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, ["stub say done"]);

        yield* settled(world, child);

        const ledger = yield* ledgerOf(world);
        const { runs } = yield* ledger.threadOf(child);
        const message = {
          threadId: child,
          requestId: RequestId.make(runs[0]?.requestId ?? ""),
          text: "stub say done",
          from: "brain",
        } as const;
        const again = yield* ledger.admit(message);

        expect(again.outcome).toBe("known");
        expect((yield* ledger.threadOf(child)).runs).toHaveLength(1);
      }),
    LIMIT
  );

  it.live(
    "carries only the new message after a completed and after a failed run, in the same agent session",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, ["stub say done"]);

        yield* settled(world, child);
        yield* follow(world, child, "stub fail the tests are red");

        const failed = yield* settled(world, child, "hand-run-2");

        expect(failed.run.activity).toBe("failed");
        yield* follow(world, child, "stub say third");

        const third = yield* settled(world, child, "hand-run-3");

        expect(third.run.activity).toBe("idle");
        expect(turnTexts(world)).toStrictEqual([
          "stub say done",
          "stub fail the tests are red",
          "stub say third",
        ]);
        expect(new Set(sessions(world)).size).toBe(1);
        expect(stubLines(world.machine, "thread/resume")).toHaveLength(2);
      }),
    LIMIT
  );

  it.live(
    "carries only the new message after a stopped run",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub say working",
          "stub wait 60000",
        ]);

        yield* eventually(
          "the first message",
          said(world, child),
          (texts) => texts.length > 0
        );
        yield* captainCalls(world, "subagent_stop", { thread_id: child });
        yield* threadWhen(
          world,
          child,
          "the stop to be confirmed",
          (thread) => thread.run.activity === "stopped"
        );
        yield* follow(world, child, "stub say again");

        const second = yield* settled(world, child, "hand-run-2");

        expect(second.run.activity).toBe("idle");
        expect(turnTexts(world)).toStrictEqual([
          "stub say working\nstub wait 60000",
          "stub say again",
        ]);
        expect(new Set(sessions(world)).size).toBe(1);
      }),
    LIMIT
  );

  it.live(
    "refuses a message while its run goes on, and a restart stops that run first",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub say working",
          "stub wait 60000",
        ]);

        yield* eventually(
          "the first message",
          said(world, child),
          (texts) => texts.length > 0
        );
        expect(yield* follow(world, child, "stub say more")).toContain(
          "takes no message during a run"
        );
        yield* captainCalls(world, "subagent_send", {
          thread_id: child,
          message: "stub say instead",
          mode: "restart",
        });

        const second = yield* settled(world, child, "hand-run-2");

        expect(second.run.activity).toBe("idle");
        expect(turnTexts(world)).toStrictEqual([
          "stub say working\nstub wait 60000",
          "stub say instead",
        ]);
      }),
    LIMIT
  );

  it.live(
    "starts late, once, when the hand comes back before its time runs out",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();

        yield* loseAfterCheck(world.machine);

        const child = yield* assign(world, ["stub say here"]);

        yield* Effect.sleep(Duration.seconds(2));
        yield* world.restart;
        expect(stubLines(world.machine)).toHaveLength(0);
        yield* comeBack(world.machine);

        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("idle");
        expect(stubLines(world.machine, "turn")).toHaveLength(1);
      }),
    LIMIT
  );
});
