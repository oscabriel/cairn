import { mkdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { HandLine, HandOrder } from "@cairn/harness/hands/HandWire";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { eventually } from "./EndToEndKit.ts";
import {
  handMachine,
  isRunning,
  killHand,
  runFolders,
  serveHand,
  stubLines,
} from "./HandKit.ts";
import type { Machine } from "./HandKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(120_000);

const WORKING = "stub say working\nstub wait 60000";

const start = (machine: Machine, text: string): HandOrder => ({
  type: "start",
  thread: "t-1",
  run: "r-1",
  agent: machine.codex,
  folder: machine.work,
  text,
  session: Option.none(),
  policy: "untrusted",
});

const attach = (cursor: number): HandOrder => ({
  type: "attach",
  thread: "t-1",
  run: "r-1",
  cursor,
});

const isEnd = (line: HandLine): boolean =>
  line.type === "event" && line.event.type === "ended";

const endOf = (line: HandLine) =>
  line.type === "event" && line.event.type === "ended"
    ? { outcome: line.event.outcome, began: line.event.began }
    : null;

const agents = (machine: Machine) =>
  stubLines(machine, "launched").filter(({ pid }) => isRunning(pid));

const working = Effect.fnUntraced(function* (machine: Machine) {
  const hand = yield* serveHand(machine);

  yield* hand.say(start(machine, WORKING));
  yield* eventually(
    "the agent to work",
    Effect.sync(() => stubLines(machine, "turn")),
    (turns) => turns.length > 0
  );
  yield* hand.hangUp;

  return path.join(runFolders(machine)[0] ?? "", "journal.jsonl");
});

describe("the hand's program", () => {
  it.live.each([
    { how: "deleted", dies: true },
    { how: "emptied", dies: true },
    { how: "deleted", dies: false },
    { how: "emptied", dies: false },
  ] as const)(
    "says a run is unknown and ends its agent when its journal is $how (its supervisor killed: $dies)",
    ({ how, dies }) =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const journal = yield* working(machine);

        if (dies) {
          yield* killHand(machine);
          expect(agents(machine)).toHaveLength(1);
        }

        yield* Effect.sync(() => {
          if (how === "deleted") {
            rmSync(journal);
          } else {
            truncateSync(journal);
          }
        });

        const hand = yield* serveHand(machine);

        yield* hand.say(attach(0));

        const ended = yield* hand.until("the run's end", isEnd);

        expect(endOf(ended)).toStrictEqual({ outcome: "unknown", began: true });
        expect(agents(machine)).toStrictEqual([]);
      }),
    LIMIT
  );

  it.live(
    "says nothing was run only for a run no supervisor ever took",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;

        yield* working(machine);

        const taken = runFolders(machine)[0] ?? "";

        yield* killHand(machine);
        yield* Effect.sync(() => {
          rmSync(taken, { recursive: true });
          mkdirSync(taken);
          writeFileSync(path.join(taken, "spec.json"), "{}");
        });

        const hand = yield* serveHand(machine);

        yield* hand.say(attach(0));
        expect(endOf(yield* hand.until("the run's end", isEnd))).toStrictEqual({
          outcome: "failed",
          began: false,
        });
      }),
    LIMIT
  );

  it.live(
    "never starts a run it has said it has no record of",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const asks = yield* serveHand(machine);

        yield* asks.say(attach(0));

        const first = yield* asks.until(
          "the first answer",
          ({ type }) => type === "absent"
        );
        const late = yield* serveHand(machine);

        yield* late.say(start(machine, WORKING));

        const second = yield* late.until(
          "the answer to the late start",
          ({ type }) => type === "absent"
        );

        expect([first, second]).toStrictEqual([
          { type: "absent", clear: true },
          { type: "absent", clear: true },
        ]);
        expect(stubLines(machine)).toStrictEqual([]);
        expect(runFolders(machine)).toStrictEqual([]);
      }),
    LIMIT
  );

  it.live(
    "starts no run whose order reaches it more than a minute after it greeted",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const later = path.join(machine.dir, "later");
        const clock = `import fs from "node:fs"; const now = Date.now; Date.now = () => now() + (fs.existsSync(${JSON.stringify(later)}) ? 61000 : 0);`;
        const hand = yield* serveHand(machine, {
          ...process.env,
          NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(clock)}`,
        });

        yield* hand.until("its greeting", ({ type }) => type === "hello");
        yield* Effect.sync(() => {
          writeFileSync(later, "");
        });
        yield* hand.say(start(machine, WORKING));
        expect(
          yield* hand.until("the answer", ({ type }) => type === "absent")
        ).toStrictEqual({ type: "absent", clear: true });
        expect(stubLines(machine)).toStrictEqual([]);
        expect(runFolders(machine)).toStrictEqual([]);
      }),
    LIMIT
  );

  it.live(
    "ends the agent before it says it has no whole record of a run",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;

        yield* working(machine);

        const hand = yield* serveHand(machine);

        yield* hand.say(attach(99));
        expect(
          yield* hand.until("the answer", ({ type }) => type === "absent")
        ).toStrictEqual({ type: "absent", clear: true });
        expect(agents(machine)).toStrictEqual([]);
      }),
    LIMIT
  );

  it.live(
    "runs on a hand without git",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const hand = yield* serveHand(machine, { PATH: machine.dir });

        yield* hand.say(start(machine, "stub say done"));
        expect(endOf(yield* hand.until("the run's end", isEnd))).toStrictEqual({
          outcome: "completed",
          began: true,
        });
      }),
    LIMIT
  );
});
