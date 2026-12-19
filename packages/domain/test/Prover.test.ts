import type { Worker } from "node:worker_threads";

import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { PROOF_LIMIT_MILLIS, proveCommand } from "./Prover.ts";

const proveInWorker = (source: string, limitMillis = PROOF_LIMIT_MILLIS) =>
  proveCommand("Thread", "SetModel", {
    limitMillis,
    worker: new URL(`data:text/javascript,${encodeURIComponent(source)}`),
  });

const watchWorkers = (watch: (worker: Worker) => void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      process.on("worker", watch);
    }),
    () =>
      Effect.sync(() => {
        process.off("worker", watch);
      })
  );

const EXITED_THREAD_ID = -1;

describe("a proof that does not finish", () => {
  it.live("is stopped at its limit even when its thread never yields", () =>
    Effect.gen(function* () {
      const started: Array<Worker> = [];

      yield* watchWorkers((worker) => {
        started.push(worker);
      });

      const stopped = yield* Effect.flip(proveInWorker("for (;;);", 500));

      expect({
        reason: stopped.reason,
        message: stopped.message,
        threads: started.map((worker) => worker.threadId),
      }).toStrictEqual({
        reason: "timeout",
        message:
          "The prover was stopped after 500 ms while still proving Thread (SetModel)",
        threads: [EXITED_THREAD_ID],
      });
    })
  );

  it.live("fails with the solver's own error when the solver crashes", () =>
    Effect.gen(function* () {
      const stopped = yield* Effect.flip(
        proveInWorker(
          'throw new WebAssembly.RuntimeError("function signature mismatch");'
        )
      );

      expect({
        reason: stopped.reason,
        message: stopped.message,
      }).toStrictEqual({
        reason: "crashed",
        message:
          "The prover stopped while proving Thread (SetModel): its worker failed: RuntimeError: function signature mismatch",
      });
    })
  );

  it.live("fails at once when the solver throws a value with no text", () =>
    Effect.gen(function* () {
      const stopped = yield* Effect.flip(
        proveInWorker("throw { toString: null };")
      );

      expect({
        reason: stopped.reason,
        message: stopped.message,
      }).toStrictEqual({
        reason: "crashed",
        message:
          "The prover stopped while proving Thread (SetModel): its worker failed: { toString: null }",
      });
    })
  );

  it.live("keeps its first error when a failed worker reports a second", () =>
    Effect.gen(function* () {
      yield* watchWorkers((worker) => {
        worker.once("error", () => {
          worker.emit("error", new Error("second"));
        });
      });

      const stopped = yield* Effect.flip(
        proveInWorker('throw new Error("first");')
      );

      expect(stopped.message).toBe(
        "The prover stopped while proving Thread (SetModel): its worker failed: Error: first"
      );
    })
  );

  it.live("fails when its worker exits without a report", () =>
    Effect.gen(function* () {
      const stopped = yield* Effect.flip(proveInWorker("process.exit(3);"));

      expect(stopped.message).toBe(
        "The prover stopped while proving Thread (SetModel): its worker left no report: Error: exit 3"
      );
    })
  );

  it.live("fails when its worker posts something that is not a report", () =>
    Effect.gen(function* () {
      const stopped = yield* Effect.flip(
        proveInWorker(
          'import { parentPort } from "node:worker_threads"; parentPort.postMessage({ verdicts: "all fine" });'
        )
      );

      expect(stopped.reason).toBe("crashed");
      expect(stopped.message).toContain(
        "The prover stopped while proving Thread (SetModel): its report is garbled: "
      );
    })
  );

  it.live("fails when its worker's report cannot be read", () =>
    Effect.gen(function* () {
      yield* watchWorkers((worker) => {
        worker.emit("messageerror", new Error("could not be deserialized"));
      });

      const stopped = yield* Effect.flip(proveInWorker("for (;;);"));

      expect({
        reason: stopped.reason,
        message: stopped.message,
      }).toStrictEqual({
        reason: "crashed",
        message:
          "The prover stopped while proving Thread (SetModel): its report could not be read: Error: could not be deserialized",
      });
    })
  );

  it.live("fails by name when the aggregate does not have the command", () =>
    Effect.gen(function* () {
      const stopped = yield* Effect.flip(proveCommand("Thread", "SetModle"));

      expect(stopped.reason).toBe("crashed");
      expect(stopped.message).toContain("Thread has no command SetModle");
    })
  );
});
