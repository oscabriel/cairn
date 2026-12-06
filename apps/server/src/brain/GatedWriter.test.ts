import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Option, Schema } from "effect";

import { testLimit, slackened } from "../EventuallyTestKit.ts";
import { MAY_HAVE_RUN } from "./Permissions.ts";

const fixture = path.join(
  import.meta.dirname,
  "fixtures",
  "gated-writer-brain.ts"
);

const FixtureLine = Schema.Union([
  Schema.Struct({ event: Schema.Literal("pending") }),
  Schema.Struct({
    event: Schema.Literal("done"),
    results: Schema.Array(Schema.String),
  }),
]);

const decodeLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(FixtureLine)
);

interface Ended {
  readonly killed: boolean;
  readonly results: Option.Option<ReadonlyArray<string>>;
}

const runFixture = (
  dir: string,
  args: ReadonlyArray<string>,
  command: string,
  killOnPending = false
) =>
  Effect.callback<Ended>((resume) => {
    const child = spawn(process.execPath, [fixture, dir, ...args], {
      env: { ...process.env, CAIRN_FIXTURE_COMMAND: command },
      stdio: ["ignore", "pipe", "inherit"],
    });

    let results = Option.none<ReadonlyArray<string>>();
    let buffered = "";

    child.stdout.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf-8");

      const lines = buffered.split("\n");

      buffered = lines.pop() ?? "";

      for (const line of lines) {
        const decoded = decodeLine(line);

        if (Option.isSome(decoded) && decoded.value.event === "done") {
          results = Option.some(decoded.value.results);
        }

        if (
          killOnPending &&
          Option.isSome(decoded) &&
          decoded.value.event === "pending"
        ) {
          child.kill("SIGKILL");
        }
      }
    });

    child.on("exit", (_code, signal) => {
      resume(Effect.succeed({ killed: signal === "SIGKILL", results }));
    });

    return Effect.sync(() => {
      child.kill("SIGKILL");
    });
  }).pipe(Effect.timeout(slackened(Duration.seconds(30))), Effect.orDie);

const runsIn = (dir: string) => {
  try {
    return readFileSync(path.join(dir, "runs.log"), "utf-8")
      .split("\n")
      .filter((line) => line !== "").length;
  } catch {
    return 0;
  }
};

const killOnce = (dir: string) =>
  `[ -e ${dir}/killed ] || { touch ${dir}/killed; kill -9 $(cat ${dir}/brain.pid); kill -9 $$; }`;

const effect = (dir: string) => `echo ran >> ${dir}/runs.log`;

interface Observed {
  readonly kills: number;
  readonly runs: number;
  readonly mayHaveRun: boolean;
}

const observe = (
  dir: string,
  kills: ReadonlyArray<Ended>,
  last: Ended
): Observed => ({
  kills: kills.filter((ended) => ended.killed).length,
  runs: runsIn(dir),
  mayHaveRun: Option.exists(last.results, (results) =>
    results.some((text) => text === MAY_HAVE_RUN)
  ),
});

const scratch = () => mkdtempSync(path.join(os.tmpdir(), "cairn-gated-"));

const control = (broken: boolean) => (broken ? ["control"] : []);

const afterMark = (broken: boolean) =>
  Effect.gen(function* () {
    const dir = scratch();
    const command = `${killOnce(dir)}; ${effect(dir)}`;

    const killed = yield* runFixture(
      dir,
      ["run", "full-access", ...control(broken)],
      command
    );

    const last = yield* runFixture(
      dir,
      ["resume", ...control(broken)],
      command
    );

    return observe(dir, [killed], last);
  });

const afterEffect = (broken: boolean) =>
  Effect.gen(function* () {
    const dir = scratch();
    const command = `${effect(dir)}; ${killOnce(dir)}`;

    const killed = yield* runFixture(
      dir,
      ["run", "full-access", ...control(broken)],
      command
    );

    const last = yield* runFixture(
      dir,
      ["resume", ...control(broken)],
      command
    );

    return observe(dir, [killed], last);
  });

const twoKills = (broken: boolean) =>
  Effect.gen(function* () {
    const dir = scratch();
    const command = `${effect(dir)}; ${killOnce(dir)}`;

    const waiting = yield* runFixture(
      dir,
      ["run", "approval-required", ...control(broken)],
      command,
      true
    );

    const accepted = yield* runFixture(
      dir,
      ["resume", "accept", ...control(broken)],
      command
    );

    const last = yield* runFixture(
      dir,
      ["resume", ...control(broken)],
      command
    );

    return observe(dir, [waiting, accepted], last);
  });

describe("a gated writer across kill -9 (probe 2)", () => {
  it.live(
    "after the mark: may have run, and the effect never ran",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* afterMark(false), {
          kills: 1,
          runs: 0,
          mayHaveRun: true,
        });

        const broken = yield* afterMark(true);

        assert.notDeepEqual(broken, { kills: 1, runs: 0, mayHaveRun: true });
        assert.strictEqual(broken.runs, 1, "the control reruns the command");
      }),
    testLimit(60_000)
  );

  it.live(
    "after the effect: may have run, and the effect ran once",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* afterEffect(false), {
          kills: 1,
          runs: 1,
          mayHaveRun: true,
        });

        const broken = yield* afterEffect(true);

        assert.strictEqual(broken.runs, 2, "the control reruns the command");
      }),
    testLimit(60_000)
  );

  it.live(
    "two kills in Supervised, one during the wait and one after the effect: the effect ran once",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* twoKills(false), {
          kills: 2,
          runs: 1,
          mayHaveRun: true,
        });

        const broken = yield* twoKills(true);

        assert.strictEqual(broken.kills, 2);
        assert.strictEqual(broken.runs, 2, "the control reruns the command");
      }),
    testLimit(60_000)
  );
});
