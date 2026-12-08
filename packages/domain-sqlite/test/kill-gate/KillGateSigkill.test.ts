import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";
import {
  Array as Arr,
  Clock,
  Duration,
  Effect,
  Option,
  Ref,
  Schema,
} from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  approvalRequestsIn,
  freePort,
  spawnWorker,
  testLimit,
  within,
} from "./KillGateProcess.ts";
import type { WorkerProcess } from "./KillGateProcess.ts";
import {
  ApprovalSummary,
  BOUNDARY_LOG,
  Conversed,
  PiTask,
  SubagentDone,
  ThreadSummary,
} from "./KillGateProtocol.ts";
import { AuthDescriptor, DEVICES_FILE, DOMAIN_PATH } from "./SpikeAuth.ts";
import {
  bearer,
  pairWithCode,
  PWA_ORIGIN,
  send,
  SocketTickets,
  SpikeUi,
  uiFor,
  viewOf,
  watchApprovals,
} from "./SpikeClient.ts";
import { SubagentId, ThreadId } from "./SpikeModel.ts";
import type {
  ApprovalDecision,
  ApprovalId,
  ThreadApprovals,
} from "./SpikeModel.ts";
import {
  approvalIdOf,
  commandIdOf,
  piTaskId,
  readMarkers,
  RUN_SHELL,
} from "./SpikePiHarness.ts";
import type { CrashPoint } from "./SpikePiHarness.ts";

const WITHIN = within(15_000);

const RECONNECTED_WITHIN = within(30_000);

const POLL = Duration.millis(25);

const KILLS_WHILE_PARKED = 6;

const CONCURRENT = 10;

const KILL_AFTER_ANSWER_MILLIS = [0, 40, 80];

const REDELIVERED_WITHIN_MILLIS = testLimit(10_000);

const SQLITE_CONTENTION = /SQLITE_BUSY|database is locked/iu;

const keyOf = (index: number) => SubagentId.make(`subagent-${index}`);

const parentOf = (index: number) => ThreadId.make(`thread-parent-${index}`);

const tempDir = Effect.acquireRelease(
  Effect.sync(() =>
    mkdtempSync(path.join(os.tmpdir(), "cairn-kill-gate-sigkill-"))
  ),
  (dir) =>
    Effect.sync(() => {
      rmSync(dir, { recursive: true, force: true });
    })
).pipe(
  Effect.map((dataDir) => ({
    dataDir,
    domainPath: path.join(dataDir, "domain.sqlite"),
    markerFile: path.join(dataDir, "effects.log"),
    boundaryFile: path.join(dataDir, BOUNDARY_LOG),
    devicesFile: path.join(dataDir, DEVICES_FILE),
  }))
);

const eventually = Effect.fnUntraced(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
  check: (value: A) => boolean,
  what: string,
  limit: Duration.Duration = WITHIN
) {
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(limit);
  let value = yield* read;

  while (!check(value)) {
    if ((yield* Clock.currentTimeMillis) > deadline) {
      return yield* Effect.die(
        `${what} did not hold within ${Duration.format(limit)}`
      );
    }

    yield* Effect.sleep(POLL);
    value = yield* read;
  }

  return value;
});

const LEASE_OUTLIVED = within(90_000);

const markers = (markerFile: string) =>
  Effect.promise(async () => await readMarkers(markerFile));

const crossings = markers;

const converse = (worker: WorkerProcess, command: string) =>
  worker.ask({ _tag: "Converse", command }, Conversed);

const toolOf = (worker: WorkerProcess, conversationId: string) =>
  worker
    .ask({ _tag: "Tasks" }, Schema.Array(PiTask))
    .pipe(
      Effect.map((tasks) =>
        Arr.findFirst(
          tasks,
          (task) =>
            task.kind === "pi.tool" && task.conversationId === conversationId
        )
      )
    );

const parkedTool = (worker: WorkerProcess, conversationId: string) =>
  eventually(
    toolOf(worker, conversationId),
    Option.exists((task) => task.status === "sleeping"),
    "a parked run_shell call"
  ).pipe(Effect.map(Option.getOrThrow));

const settledTask = (
  worker: WorkerProcess,
  taskId: number,
  limit: Duration.Duration = WITHIN
) =>
  eventually(
    worker
      .ask({ _tag: "Task", taskId }, Schema.NullOr(PiTask))
      .pipe(Effect.map(Option.fromNullishOr)),
    Option.exists((task) => task.status === "terminal"),
    `run_shell task ${taskId} settling`,
    limit
  ).pipe(Effect.map(Option.getOrThrow));

const approvalOf = (worker: WorkerProcess, approvalId: ApprovalId) =>
  worker.ask({ _tag: "ApprovalOf", approvalId }, ApprovalSummary);

const threadOf = (worker: WorkerProcess, threadId: ThreadId) =>
  worker.ask({ _tag: "ThreadOf", threadId }, ThreadSummary);

const subagentStatus = (worker: WorkerProcess, index: number) =>
  worker.ask({ _tag: "SubagentStatus", key: keyOf(index) }, Schema.String);

const pair = (worker: WorkerProcess) =>
  pairWithCode(worker.baseUrl, worker.ready.pairingCode);

const describeBrain = (worker: WorkerProcess) =>
  send(
    HttpClientRequest.get(`${worker.baseUrl}/api/auth/descriptor`, {
      headers: { origin: PWA_ORIGIN },
    })
  ).pipe(
    Effect.flatMap((response) =>
      HttpClientResponse.schemaBodyJson(AuthDescriptor)(response).pipe(
        Effect.map((descriptor) => ({ descriptor, response }))
      )
    )
  );

const domainStatus = (worker: WorkerProcess, token: string) =>
  send(
    HttpClientRequest.post(`${worker.baseUrl}${DOMAIN_PATH}`, {
      headers: bearer(token),
    }).pipe(HttpClientRequest.bodyJsonUnsafe({}))
  ).pipe(Effect.map((response) => response.status));

const ticketStatus = (worker: WorkerProcess, token: string) =>
  send(
    HttpClientRequest.post(`${worker.baseUrl}/api/auth/ws-ticket`, {
      headers: bearer(token),
    })
  ).pipe(Effect.map((response) => response.status));

const viewUntil = (
  worker: WorkerProcess,
  token: string,
  threadId: ThreadId,
  check: (view: ThreadApprovals) => boolean,
  what: string
) =>
  eventually(
    viewOf(worker.baseUrl, token, threadId).pipe(
      Effect.map(Option.fromNullishOr)
    ),
    Option.exists(check),
    what
  ).pipe(Effect.map(Option.getOrThrow));

const answer = (
  worker: WorkerProcess,
  token: string,
  approvalId: ApprovalId,
  threadId: ThreadId,
  decision: ApprovalDecision
) =>
  SpikeUi.AnswerToolApproval.make({
    input: { approvalId, threadId, decision },
  }).effect.pipe(Effect.provide(uiFor(worker.baseUrl, token)));

const isPending = (approvalId: ApprovalId) => (view: ThreadApprovals) =>
  view.pending.some((entry) => entry.approvalId === approvalId);

const isSettled =
  (
    approvalId: ApprovalId,
    state: ThreadApprovals["settled"][number]["state"]
  ) =>
  (view: ThreadApprovals) =>
    view.pending.length === 0 &&
    view.settled.some(
      (entry) => entry.approvalId === approvalId && entry.state === state
    );

const parkUntilKilled = Effect.fnUntraced(function* (
  dataDir: string,
  conversationId: string,
  approvalId: ApprovalId
) {
  const worker = yield* spawnWorker({ dataDir });
  const tool = yield* parkedTool(worker, conversationId);

  assert.strictEqual(tool.restarts, 0);
  assert.deepStrictEqual(yield* approvalOf(worker, approvalId), {
    requested: true,
    state: "pending",
  });

  yield* worker.sigkill;
}, Effect.scoped);

const crashAt = Effect.fnUntraced(function* (
  dataDir: string,
  point: CrashPoint,
  command: string
) {
  const worker = yield* spawnWorker({ dataDir, crashAt: point });
  const conversation = yield* converse(worker, command);

  return { worker, conversation };
});

describe("the kill-gate spike on DomainSqlite and pi-durable 1.8, under real SIGKILL", () => {
  it.live(
    "a parked run_shell survives six SIGKILLs untouched, then runs once on an answer from the device paired before the first kill, and stays allowed",
    () =>
      Effect.gen(function* () {
        const { dataDir, domainPath, markerFile, boundaryFile, devicesFile } =
          yield* tempDir;

        const { conversationId, threadId, approvalId, taskId, token } =
          yield* Effect.scoped(
            Effect.gen(function* () {
              const worker = yield* spawnWorker({ dataDir });
              const conversation = yield* converse(worker, "echo survived");
              const tool = yield* parkedTool(
                worker,
                conversation.conversationId
              );
              const asked = approvalIdOf(piTaskId(tool.id));

              assert.strictEqual(tool.restarts, 0);

              const { paired } = yield* pair(worker);
              const view = yield* viewUntil(
                worker,
                paired.token,
                conversation.threadId,
                (current) => current.pending.length === 1,
                "the pending approval"
              );

              assert.deepStrictEqual(view.pending, [
                { approvalId: asked, toolTaskId: tool.id, toolName: RUN_SHELL },
              ]);

              yield* worker.sigkill;

              return {
                ...conversation,
                approvalId: asked,
                taskId: tool.id,
                token: paired.token,
              };
            })
          );

        for (const _kill of Arr.range(2, KILLS_WHILE_PARKED)) {
          yield* parkUntilKilled(dataDir, conversationId, approvalId);
        }

        assert.isTrue(existsSync(devicesFile));
        assert.deepStrictEqual(yield* markers(markerFile), []);
        assert.deepStrictEqual(yield* crossings(boundaryFile), [
          "after_request_before_park",
        ]);
        assert.strictEqual(approvalRequestsIn(domainPath, approvalId), 1);

        yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });
            const tool = yield* parkedTool(worker, conversationId);

            assert.strictEqual(tool.id, taskId);
            assert.strictEqual(tool.restarts, 0);
            assert.deepStrictEqual(yield* markers(markerFile), []);

            const { descriptor, response } = yield* describeBrain(worker);

            assert.strictEqual(
              response.headers["access-control-allow-origin"],
              PWA_ORIGIN
            );
            assert.deepStrictEqual(descriptor.authModes, [
              "pairing-code",
              "bearer-access-token",
              "ws-ticket",
            ]);

            const asking = yield* viewUntil(
              worker,
              token,
              threadId,
              (view) => view.pending.length === 1,
              "the pending approval after six SIGKILLs, read with the pre-crash token"
            );

            assert.deepStrictEqual(asking.pending, [
              { approvalId, toolTaskId: taskId, toolName: RUN_SHELL },
            ]);

            const answered = yield* answer(
              worker,
              token,
              approvalId,
              threadId,
              "accept_for_thread"
            );

            assert.strictEqual(answered.commits.length, 2);

            const settled = yield* settledTask(worker, taskId);

            assert.strictEqual(settled.outcome, "completed");
            assert.deepStrictEqual(yield* crossings(boundaryFile), [
              "after_request_before_park",
              "before_pi_signal",
              "after_memo_before_complete",
            ]);
            assert.deepStrictEqual(yield* markers(markerFile), [
              `${commandIdOf(piTaskId(taskId))} echo survived`,
            ]);
            assert.include(
              (yield* threadOf(worker, threadId)).allow,
              RUN_SHELL
            );

            yield* worker.sigkill;
          })
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });

            assert.deepStrictEqual((yield* threadOf(worker, threadId)).allow, [
              RUN_SHELL,
            ]);
            assert.deepStrictEqual(yield* approvalOf(worker, approvalId), {
              requested: true,
              state: "accepted",
            });

            const final = yield* viewUntil(
              worker,
              token,
              threadId,
              (view) => view.allowedTools.length === 1,
              "run_shell allowed after one more restart"
            );

            assert.deepStrictEqual(final.pending, []);
            assert.deepStrictEqual(final.settled, [
              { approvalId, toolName: RUN_SHELL, state: "accepted" },
            ]);
            assert.deepStrictEqual(final.allowedTools, [RUN_SHELL]);
            assert.deepStrictEqual(yield* markers(markerFile), [
              `${commandIdOf(piTaskId(taskId))} echo survived`,
            ]);
          })
        );

        assert.strictEqual(approvalRequestsIn(domainPath, approvalId), 1);
      }).pipe(Effect.scoped),
    testLimit(180_000)
  );

  it.live(
    "a device grant and its revocation survive SIGKILL: a revoked token gets 401 after restart while another device keeps reading",
    () =>
      Effect.gen(function* () {
        const { dataDir } = yield* tempDir;
        const threadId = ThreadId.make("thread-grants");

        const first = yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });
            const { paired } = yield* pair(worker);

            assert.isNull(
              yield* viewOf(worker.baseUrl, paired.token, threadId)
            );

            yield* worker.sigkill;

            return paired;
          })
        );

        const second = yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });

            assert.isNull(yield* viewOf(worker.baseUrl, first.token, threadId));

            const { paired } = yield* pair(worker);

            assert.isTrue(
              yield* worker.ask(
                { _tag: "Revoke", deviceId: first.deviceId },
                Schema.Boolean
              )
            );
            assert.strictEqual(yield* domainStatus(worker, first.token), 401);

            yield* worker.sigkill;

            return paired;
          })
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });

            assert.strictEqual(yield* domainStatus(worker, first.token), 401);
            assert.strictEqual(yield* ticketStatus(worker, first.token), 401);
            assert.strictEqual(yield* ticketStatus(worker, second.token), 200);
            assert.isNull(
              yield* viewOf(worker.baseUrl, second.token, threadId)
            );
          })
        );
      }).pipe(Effect.scoped),
    testLimit(90_000)
  );

  describe("SIGKILL at a hard cross-store boundary", () => {
    it.live(
      "after RequestApproval commits and before the park commits: the rerun dedupes to one approval, which runs once",
      () =>
        Effect.gen(function* () {
          const { dataDir, domainPath, markerFile, boundaryFile } =
            yield* tempDir;

          const { conversationId, threadId, requestedId } =
            yield* Effect.scoped(
              Effect.gen(function* () {
                const { worker, conversation } = yield* crashAt(
                  dataDir,
                  "after_request_before_park",
                  "echo deduped"
                );

                assert.strictEqual(
                  yield* worker.boundary,
                  "after_request_before_park"
                );

                const running = Option.getOrThrow(
                  yield* toolOf(worker, conversation.conversationId)
                );

                assert.strictEqual(running.status, "running");

                yield* worker.sigkill;

                return {
                  ...conversation,
                  requestedId: approvalIdOf(piTaskId(running.id)),
                };
              })
            );

          assert.strictEqual(approvalRequestsIn(domainPath, requestedId), 1);

          const { approvalId, taskId } = yield* Effect.scoped(
            Effect.gen(function* () {
              const worker = yield* spawnWorker({ dataDir });
              const tool = yield* parkedTool(worker, conversationId);
              const asked = approvalIdOf(piTaskId(tool.id));

              assert.strictEqual(asked, requestedId);
              assert.deepStrictEqual(yield* crossings(boundaryFile), [
                "after_request_before_park",
                "after_request_before_park",
              ]);

              const { paired } = yield* pair(worker);
              const view = yield* viewUntil(
                worker,
                paired.token,
                threadId,
                (current) => current.pending.length > 0,
                "the pending approval after the rerun"
              );

              assert.deepStrictEqual(view.pending, [
                { approvalId: asked, toolTaskId: tool.id, toolName: RUN_SHELL },
              ]);

              yield* answer(
                worker,
                paired.token,
                asked,
                threadId,
                "accept_once"
              );

              const settled = yield* settledTask(worker, tool.id);

              assert.strictEqual(settled.outcome, "completed");
              assert.deepStrictEqual(yield* markers(markerFile), [
                `${commandIdOf(piTaskId(tool.id))} echo deduped`,
              ]);
              assert.deepStrictEqual(yield* crossings(boundaryFile), [
                "after_request_before_park",
                "after_request_before_park",
                "before_pi_signal",
                "after_memo_before_complete",
              ]);

              yield* worker.sigkill;

              return { approvalId: asked, taskId: tool.id };
            })
          );

          assert.strictEqual(approvalRequestsIn(domainPath, approvalId), 1);
          assert.isAbove(taskId, 0);
        }).pipe(Effect.scoped),
      testLimit(90_000)
    );

    it.live(
      "an answer that lands before the tool parks: pi-durable keeps the early signal, the sleep wakes at once, and the tool runs once",
      () =>
        Effect.gen(function* () {
          const { dataDir, markerFile, boundaryFile } = yield* tempDir;
          const worker = yield* spawnWorker({
            dataDir,
            pauseAt: "after_request_before_park",
          });
          const conversation = yield* converse(worker, "echo early");

          assert.strictEqual(
            yield* worker.boundary,
            "after_request_before_park"
          );

          const running = Option.getOrThrow(
            yield* toolOf(worker, conversation.conversationId)
          );
          const asked = approvalIdOf(piTaskId(running.id));

          assert.strictEqual(running.status, "running");
          assert.deepStrictEqual(yield* approvalOf(worker, asked), {
            requested: true,
            state: "pending",
          });

          const { paired } = yield* pair(worker);

          yield* answer(
            worker,
            paired.token,
            asked,
            conversation.threadId,
            "accept_once"
          );
          yield* eventually(
            crossings(boundaryFile),
            (seen) => seen.includes("before_pi_signal"),
            "the approval signal sent while the tool still runs"
          );

          const stillRunning = Option.getOrThrow(
            yield* toolOf(worker, conversation.conversationId)
          );

          assert.strictEqual(stillRunning.status, "running");
          assert.deepStrictEqual(yield* markers(markerFile), []);
          assert.isTrue(yield* worker.ask({ _tag: "Resume" }, Schema.Boolean));

          const settled = yield* settledTask(worker, running.id);

          assert.strictEqual(settled.outcome, "completed");
          assert.strictEqual(settled.restarts, 0);
          assert.deepStrictEqual(yield* markers(markerFile), [
            `${commandIdOf(piTaskId(running.id))} echo early`,
          ]);
          assert.deepStrictEqual(yield* crossings(boundaryFile), [
            "after_request_before_park",
            "before_pi_signal",
            "after_memo_before_complete",
          ]);
          assert.deepStrictEqual(yield* approvalOf(worker, asked), {
            requested: true,
            state: "accepted",
          });
        }).pipe(Effect.scoped),
      testLimit(60_000)
    );

    it.live(
      "after AnswerToolApproval commits and before pi.signal runs: the outbox redelivers ApprovalAnswered promptly after restart, and the tool runs once",
      () =>
        Effect.gen(function* () {
          const { dataDir, markerFile, boundaryFile } = yield* tempDir;

          const { taskId } = yield* Effect.scoped(
            Effect.gen(function* () {
              const { worker, conversation } = yield* crashAt(
                dataDir,
                "before_pi_signal",
                "echo redelivered"
              );
              const tool = yield* parkedTool(
                worker,
                conversation.conversationId
              );
              const { paired } = yield* pair(worker);

              yield* answer(
                worker,
                paired.token,
                approvalIdOf(piTaskId(tool.id)),
                conversation.threadId,
                "accept_once"
              );

              assert.strictEqual(yield* worker.boundary, "before_pi_signal");
              assert.deepStrictEqual(yield* markers(markerFile), []);

              yield* worker.sigkill;

              return { taskId: tool.id };
            })
          );

          yield* Effect.scoped(
            Effect.gen(function* () {
              const restartedAt = yield* Clock.currentTimeMillis;
              const worker = yield* spawnWorker({ dataDir });
              const settled = yield* settledTask(
                worker,
                taskId,
                LEASE_OUTLIVED
              );
              const redeliveredIn =
                (yield* Clock.currentTimeMillis) - restartedAt;

              assert.strictEqual(settled.outcome, "completed");
              assert.isBelow(redeliveredIn, REDELIVERED_WITHIN_MILLIS);
              assert.deepStrictEqual(yield* markers(markerFile), [
                `${commandIdOf(piTaskId(taskId))} echo redelivered`,
              ]);
              assert.deepStrictEqual(yield* crossings(boundaryFile), [
                "after_request_before_park",
                "before_pi_signal",
                "before_pi_signal",
                "after_memo_before_complete",
              ]);
              assert.deepStrictEqual(
                yield* approvalOf(worker, approvalIdOf(piTaskId(taskId))),
                { requested: true, state: "accepted" }
              );
            })
          );
        }).pipe(Effect.scoped),
      testLimit(90_000)
    );

    it.live(
      "SIGKILL 0, 40 and 80 ms after AnswerToolApproval returns: the decision, the outbox and pi.signal converge to one accepted approval, an allowed tool and one side effect",
      () =>
        Effect.forEach(
          KILL_AFTER_ANSWER_MILLIS,
          (delay) =>
            Effect.gen(function* () {
              const { dataDir, markerFile } = yield* tempDir;
              const command = `echo killed ${delay}ms after the answer`;

              const { threadId, approvalId, taskId, token } =
                yield* Effect.scoped(
                  Effect.gen(function* () {
                    const worker = yield* spawnWorker({ dataDir });
                    const conversation = yield* converse(worker, command);
                    const tool = yield* parkedTool(
                      worker,
                      conversation.conversationId
                    );
                    const asked = approvalIdOf(piTaskId(tool.id));
                    const { paired } = yield* pair(worker);
                    const answered = yield* answer(
                      worker,
                      paired.token,
                      asked,
                      conversation.threadId,
                      "accept_for_thread"
                    );

                    assert.strictEqual(answered.commits.length, 2);

                    yield* Effect.sleep(Duration.millis(delay));
                    yield* worker.sigkill;

                    return {
                      threadId: conversation.threadId,
                      approvalId: asked,
                      taskId: tool.id,
                      token: paired.token,
                    };
                  })
                );

              yield* Effect.scoped(
                Effect.gen(function* () {
                  const worker = yield* spawnWorker({ dataDir });
                  const settled = yield* settledTask(
                    worker,
                    taskId,
                    LEASE_OUTLIVED
                  );

                  assert.strictEqual(settled.outcome, "completed");
                  assert.deepStrictEqual(
                    yield* approvalOf(worker, approvalId),
                    { requested: true, state: "accepted" }
                  );
                  assert.deepStrictEqual(
                    (yield* threadOf(worker, threadId)).allow,
                    [RUN_SHELL]
                  );

                  const view = yield* viewUntil(
                    worker,
                    token,
                    threadId,
                    isSettled(approvalId, "accepted"),
                    `the accepted approval after a kill ${delay}ms after the answer`
                  );

                  assert.deepStrictEqual(view.allowedTools, [RUN_SHELL]);
                  assert.deepStrictEqual(yield* markers(markerFile), [
                    `${commandIdOf(piTaskId(taskId))} ${command}`,
                  ]);
                })
              );
            }).pipe(Effect.scoped),
          { discard: true }
        ),
      testLimit(180_000)
    );

    it.live(
      "after the cairn.effect memo and its side effect, before the tool's completion commits: the rerun does not run it again",
      () =>
        Effect.gen(function* () {
          const { dataDir, markerFile, boundaryFile } = yield* tempDir;

          const { taskId } = yield* Effect.scoped(
            Effect.gen(function* () {
              const { worker, conversation } = yield* crashAt(
                dataDir,
                "after_memo_before_complete",
                "echo memoized"
              );
              const tool = yield* parkedTool(
                worker,
                conversation.conversationId
              );
              const { paired } = yield* pair(worker);

              yield* answer(
                worker,
                paired.token,
                approvalIdOf(piTaskId(tool.id)),
                conversation.threadId,
                "accept_once"
              );

              assert.strictEqual(
                yield* worker.boundary,
                "after_memo_before_complete"
              );
              assert.strictEqual((yield* markers(markerFile)).length, 1);

              yield* worker.sigkill;

              return { taskId: tool.id };
            })
          );

          yield* Effect.scoped(
            Effect.gen(function* () {
              const worker = yield* spawnWorker({ dataDir });
              const settled = yield* settledTask(worker, taskId);

              assert.strictEqual(settled.outcome, "completed");
              assert.deepStrictEqual(yield* markers(markerFile), [
                `${commandIdOf(piTaskId(taskId))} echo memoized`,
              ]);
              assert.deepStrictEqual(yield* crossings(boundaryFile), [
                "after_request_before_park",
                "before_pi_signal",
                "after_memo_before_complete",
              ]);
            })
          );
        }).pipe(Effect.scoped),
      testLimit(90_000)
    );
  });

  it.live(
    "a StartSubagent saga parked on its DurableDeferred survives SIGKILL, takes the signal after restart and completes once",
    () =>
      Effect.gen(function* () {
        const { dataDir } = yield* tempDir;
        const index = 1;

        yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });

            yield* worker.ask(
              {
                _tag: "StartSubagent",
                key: keyOf(index),
                threadId: parentOf(index),
                task: "outlive a SIGKILL",
              },
              Schema.Null
            );
            yield* eventually(
              subagentStatus(worker, index),
              (status) => status === "Running",
              "the saga parked on its deferred"
            );

            yield* worker.sigkill;
          })
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });

            assert.strictEqual(yield* subagentStatus(worker, index), "Running");

            yield* worker.ask(
              {
                _tag: "SignalSubagent",
                key: keyOf(index),
                outcome: "failed",
              },
              Schema.Null
            );

            const done = yield* worker.ask(
              { _tag: "SubagentResult", key: keyOf(index) },
              SubagentDone
            );

            assert.deepStrictEqual(done, {
              childThreadId: ThreadId.make(
                `${parentOf(index)}/subagent/${keyOf(index)}`
              ),
              outcome: "failed",
            });
            assert.strictEqual(
              yield* subagentStatus(worker, index),
              "Completed"
            );

            yield* worker.sigkill;
          })
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });

            assert.strictEqual(
              yield* subagentStatus(worker, index),
              "Completed"
            );
            assert.deepStrictEqual(
              (yield* worker.ask(
                { _tag: "SubagentResult", key: keyOf(index) },
                SubagentDone
              )).outcome,
              "failed"
            );
          })
        );
      }).pipe(Effect.scoped),
    testLimit(90_000)
  );

  it.live(
    "a live ThreadApprovalsView read through SpikeUi on browser WebSockets follows a parked approval to cancelled, and the abort survives SIGKILL",
    () =>
      Effect.gen(function* () {
        const { dataDir, markerFile, boundaryFile } = yield* tempDir;

        const { threadId, approvalId, taskId, token } = yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });
            const conversation = yield* converse(worker, "rm -rf build");
            const tool = yield* parkedTool(worker, conversation.conversationId);
            const asked = approvalIdOf(piTaskId(tool.id));
            const { paired } = yield* pair(worker);

            yield* Effect.scoped(
              Effect.gen(function* () {
                const live = yield* watchApprovals(conversation.threadId);
                const first = yield* live.until(
                  isPending(asked),
                  "the pending approval",
                  WITHIN
                );

                assert.deepStrictEqual(first.pending, [
                  {
                    approvalId: asked,
                    toolTaskId: tool.id,
                    toolName: RUN_SHELL,
                  },
                ]);
                assert.strictEqual(
                  yield* worker.ask(
                    { _tag: "Abort", taskId: tool.id },
                    Schema.String
                  ),
                  "marked"
                );

                const last = yield* live.until(
                  isSettled(asked, "cancelled"),
                  "the cancellation",
                  WITHIN
                );

                assert.deepStrictEqual(last.settled, [
                  {
                    approvalId: asked,
                    toolName: RUN_SHELL,
                    state: "cancelled",
                  },
                ]);
                assert.isAtLeast((yield* SocketTickets.use(Ref.get)).length, 1);
              })
            ).pipe(Effect.provide(uiFor(worker.baseUrl, paired.token)));

            assert.deepStrictEqual(yield* approvalOf(worker, asked), {
              requested: true,
              state: "cancelled",
            });

            yield* worker.sigkill;

            return {
              threadId: conversation.threadId,
              approvalId: asked,
              taskId: tool.id,
              token: paired.token,
            };
          })
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });

            assert.deepStrictEqual(yield* approvalOf(worker, approvalId), {
              requested: true,
              state: "cancelled",
            });

            const settled = yield* settledTask(worker, taskId);

            assert.strictEqual(settled.outcome, "aborted");

            const view = yield* viewUntil(
              worker,
              token,
              threadId,
              (current) => current.settled.length === 1,
              "the cancelled approval after restart"
            );

            assert.deepStrictEqual(view.pending, []);
            assert.deepStrictEqual(view.settled, [
              { approvalId, toolName: RUN_SHELL, state: "cancelled" },
            ]);
            assert.deepStrictEqual(yield* markers(markerFile), []);
            assert.deepStrictEqual(yield* crossings(boundaryFile), [
              "after_request_before_park",
            ]);
          })
        );
      }).pipe(Effect.scoped),
    testLimit(90_000)
  );

  it.live(
    "a live SpikeUi read reconnects with a fresh ticket after the brain is SIGKILLed and restarted on its address, then pushes the answer",
    () =>
      Effect.gen(function* () {
        const { dataDir, markerFile } = yield* tempDir;
        const port = yield* freePort;
        const first = yield* spawnWorker({ dataDir, port });
        const conversation = yield* converse(first, "echo reconnected");
        const tool = yield* parkedTool(first, conversation.conversationId);
        const asked = approvalIdOf(piTaskId(tool.id));
        const { paired } = yield* pair(first);

        yield* Effect.scoped(
          Effect.gen(function* () {
            const tickets = yield* SocketTickets;
            const live = yield* watchApprovals(conversation.threadId);

            yield* live.until(isPending(asked), "the pending approval", WITHIN);

            const initial = yield* eventually(
              Ref.get(tickets),
              (seen) => seen.length >= 1,
              "the initial live read ticket",
              WITHIN
            );
            const before = initial.length;

            assert.isAtLeast(before, 1);

            yield* first.sigkill;

            const second = yield* spawnWorker({ dataDir, port });

            assert.strictEqual(second.baseUrl, first.baseUrl);

            const parked = yield* parkedTool(
              second,
              conversation.conversationId
            );

            assert.strictEqual(parked.id, tool.id);

            yield* eventually(
              Ref.get(tickets),
              (seen) => seen.length > before,
              "a fresh ticket for the reconnecting live read",
              RECONNECTED_WITHIN
            );
            yield* answer(
              second,
              paired.token,
              asked,
              conversation.threadId,
              "accept_for_thread"
            );

            const accepted = yield* live.until(
              (view) =>
                isSettled(asked, "accepted")(view) &&
                view.allowedTools.includes(RUN_SHELL),
              "the answer after the restart",
              RECONNECTED_WITHIN
            );

            assert.deepStrictEqual(accepted.settled, [
              { approvalId: asked, toolName: RUN_SHELL, state: "accepted" },
            ]);

            const used = yield* Ref.get(tickets);

            assert.strictEqual(new Set(used).size, used.length);

            const pushes = yield* live.pushes;
            const pendingAt = pushes.findIndex(isPending(asked));
            const acceptedAt = pushes.findIndex(isSettled(asked, "accepted"));

            assert.isAtLeast(pendingAt, 0);
            assert.isAbove(acceptedAt, pendingAt);

            const settled = yield* settledTask(second, tool.id);

            assert.strictEqual(settled.outcome, "completed");
            assert.deepStrictEqual(yield* markers(markerFile), [
              `${commandIdOf(piTaskId(tool.id))} echo reconnected`,
            ]);
          })
        ).pipe(Effect.provide(uiFor(first.baseUrl, paired.token)));
      }).pipe(Effect.scoped),
    testLimit(120_000)
  );

  it.live(
    "ten concurrent threads, approvals, live SpikeUi reads and StartSubagent sagas converge across the three SQLite files without contention",
    () =>
      Effect.gen(function* () {
        const { dataDir, markerFile } = yield* tempDir;
        const indices = Arr.range(1, CONCURRENT);

        const threads = yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });
            const { paired } = yield* pair(worker);

            const parked = yield* Effect.scoped(
              Effect.gen(function* () {
                const [conversations] = yield* Effect.all(
                  [
                    Effect.forEach(
                      indices,
                      (index) =>
                        converse(worker, `echo concurrent ${index}`).pipe(
                          Effect.flatMap((conversation) =>
                            watchApprovals(conversation.threadId).pipe(
                              Effect.map((live) => ({ ...conversation, live }))
                            )
                          )
                        ),
                      { concurrency: "unbounded" }
                    ),
                    Effect.forEach(
                      indices,
                      (index) =>
                        worker.ask(
                          {
                            _tag: "StartSubagent",
                            key: keyOf(index),
                            threadId: parentOf(index),
                            task: `look around ${index}`,
                          },
                          Schema.Null
                        ),
                      { concurrency: "unbounded" }
                    ),
                  ],
                  { concurrency: "unbounded" }
                );

                const asking = yield* Effect.forEach(
                  conversations,
                  (conversation) =>
                    parkedTool(worker, conversation.conversationId).pipe(
                      Effect.flatMap((tool) => {
                        const approvalId = approvalIdOf(piTaskId(tool.id));

                        return conversation.live
                          .until(
                            isPending(approvalId),
                            `the live pending approval of ${conversation.threadId}`,
                            WITHIN
                          )
                          .pipe(
                            Effect.as({
                              ...conversation,
                              taskId: tool.id,
                              approvalId,
                            })
                          );
                      })
                    ),
                  { concurrency: "unbounded" }
                );

                yield* Effect.forEach(
                  indices,
                  (index) =>
                    eventually(
                      subagentStatus(worker, index),
                      (status) => status === "Running",
                      `subagent ${index} running`
                    ),
                  { concurrency: "unbounded" }
                );

                const [answers] = yield* Effect.all(
                  [
                    Effect.forEach(
                      asking,
                      (thread) =>
                        answer(
                          worker,
                          paired.token,
                          thread.approvalId,
                          thread.threadId,
                          "accept_once"
                        ),
                      { concurrency: "unbounded" }
                    ),
                    Effect.forEach(
                      indices,
                      (index) =>
                        worker.ask(
                          {
                            _tag: "SignalSubagent",
                            key: keyOf(index),
                            outcome: "answered",
                          },
                          Schema.Null
                        ),
                      { concurrency: "unbounded" }
                    ),
                  ],
                  { concurrency: "unbounded" }
                );

                assert.strictEqual(answers.length, CONCURRENT);

                const seen = yield* Effect.forEach(
                  asking,
                  (thread) =>
                    thread.live.until(
                      isSettled(thread.approvalId, "accepted"),
                      `the live accepted approval of ${thread.threadId}`,
                      WITHIN
                    ),
                  { concurrency: "unbounded" }
                );

                assert.deepStrictEqual(
                  seen.map((view) => view.settled.length),
                  indices.map(() => 1)
                );

                return asking.map(({ live: _live, ...thread }) => thread);
              })
            ).pipe(Effect.provide(uiFor(worker.baseUrl, paired.token)));

            const results = yield* Effect.forEach(
              indices,
              (index) =>
                worker.ask(
                  { _tag: "SubagentResult", key: keyOf(index) },
                  SubagentDone
                ),
              { concurrency: "unbounded" }
            );

            assert.deepStrictEqual(
              results.map((result) => result.outcome),
              indices.map(() => "answered")
            );

            const settled = yield* Effect.forEach(
              parked,
              (thread) => settledTask(worker, thread.taskId),
              { concurrency: "unbounded" }
            );

            assert.deepStrictEqual(
              settled.map((task) => task.outcome),
              indices.map(() => "completed")
            );

            const ran = yield* markers(markerFile);

            assert.strictEqual(ran.length, CONCURRENT);
            assert.strictEqual(new Set(ran).size, CONCURRENT);
            assert.notMatch(worker.output(), SQLITE_CONTENTION);

            yield* worker.sigkill;

            return { parked, token: paired.token };
          })
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const worker = yield* spawnWorker({ dataDir });

            yield* Effect.forEach(
              threads.parked,
              (thread) =>
                viewUntil(
                  worker,
                  threads.token,
                  thread.threadId,
                  isSettled(thread.approvalId, "accepted"),
                  `the accepted approval of ${thread.threadId} after restart`
                ),
              { concurrency: "unbounded" }
            );

            const statuses = yield* Effect.forEach(
              indices,
              (index) => subagentStatus(worker, index),
              { concurrency: "unbounded" }
            );

            assert.deepStrictEqual(
              statuses,
              indices.map(() => "Completed")
            );
            assert.strictEqual((yield* markers(markerFile)).length, CONCURRENT);
            assert.notMatch(worker.output(), SQLITE_CONTENTION);
          })
        );
      }).pipe(Effect.scoped),
    testLimit(120_000)
  );
});
