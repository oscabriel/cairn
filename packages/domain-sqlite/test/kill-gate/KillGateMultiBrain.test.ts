import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { TaskInspection } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Clock, Context, Duration, Effect, Layer, Option, Ref } from "effect";
import { HttpClientRequest } from "effect/http";

import * as DomainSqlite from "../../src/DomainSqlite.ts";
import { testLimit, within } from "./KillGateProcess.ts";
import { DeviceGrants, DOMAIN_PATH, SpikeServerUrl } from "./SpikeAuth.ts";
import {
  bearer,
  pairWithCode,
  PWA_ORIGIN,
  send,
  SocketTickets,
  SpikeUi,
  uiFor,
  watchApprovals,
} from "./SpikeClient.ts";
import type { ApprovalDecision, ThreadApprovals } from "./SpikeModel.ts";
import {
  approvalIdOf,
  commandIdOf,
  commandScript,
  piContext,
  readMarkers,
  RUN_SHELL,
  SPIKE_MODEL,
  SpikePiHarness,
  threadIdOf,
} from "./SpikePiHarness.ts";
import { spikeWorld } from "./SpikeWorld.ts";

const WITHIN = within(15_000);

const POLL = Duration.millis(20);

const pi = <A>(run: () => Promise<A>) => Effect.promise(run);

const eventually = Effect.fnUntraced(function* <A>(
  read: Effect.Effect<A>,
  check: (value: A) => boolean,
  what: string
) {
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(WITHIN);
  let value = yield* read;

  while (!check(value)) {
    if ((yield* Clock.currentTimeMillis) > deadline) {
      return yield* Effect.die(
        `${what} did not hold within ${Duration.format(WITHIN)}`
      );
    }

    yield* Effect.sleep(POLL);
    value = yield* read;
  }

  return value;
});

const bootBrain = Effect.fnUntraced(function* (brainId: string) {
  const dataDir = yield* Effect.acquireRelease(
    Effect.sync(() =>
      mkdtempSync(path.join(os.tmpdir(), `cairn-kill-gate-${brainId}-`))
    ),
    (dir) =>
      Effect.sync(() => {
        rmSync(dir, { recursive: true, force: true });
      })
  );
  const context = yield* Layer.build(
    spikeWorld({
      platform: DomainSqlite.layer({
        domainPath: path.join(dataDir, "domain.sqlite"),
        workflowsPath: path.join(dataDir, "workflows.sqlite"),
      }),
      dataDir,
      brainId,
      allowedOrigins: [PWA_ORIGIN],
      script: commandScript,
    })
  );
  const { http } = Context.get(context, SpikeServerUrl);
  const { harness, markerFile } = Context.get(context, SpikePiHarness);
  const grants = Context.get(context, DeviceGrants);
  const code = yield* grants.issuePairingCode;
  const { paired } = yield* pairWithCode(http, code);

  return {
    brainId,
    http,
    harness,
    markerFile,
    grants,
    deviceId: paired.deviceId,
    token: paired.token,
  };
});

type Brain = Effect.Success<ReturnType<typeof bootBrain>>;

const parkedTool = (brain: Brain, conversationId: string) =>
  eventually(
    pi(async () => await brain.harness.inspect(piContext)).pipe(
      Effect.map((inspection) =>
        Option.fromUndefinedOr(
          inspection.tasks.find(
            (task: TaskInspection) =>
              task.record.kind === "pi.tool" &&
              String(task.record.conversationId) === conversationId &&
              task.state.kind === "sleeping"
          )
        )
      )
    ),
    Option.isSome,
    `a parked run_shell call on ${brain.brainId}`
  ).pipe(Effect.map(Option.getOrThrow));

const settledState = (decision: ApprovalDecision) =>
  decision === "decline" ? "declined" : "accepted";

const drive = Effect.fnUntraced(function* (
  brain: Brain,
  command: string,
  decision: ApprovalDecision
) {
  const conversation = yield* pi(
    async () =>
      await brain.harness.createConversation(
        { ownership: { kind: "ownerless" }, agent: { model: SPIKE_MODEL } },
        piContext
      )
  );
  const threadId = threadIdOf(conversation.id);
  const live = yield* watchApprovals(threadId);
  const turn = yield* pi(
    async () =>
      await conversation.submit(
        { type: "input", content: command, requestId: command },
        piContext
      )
  );
  const tool = yield* parkedTool(brain, String(conversation.id));
  const approvalId = approvalIdOf(tool.record.id);

  yield* live.until(
    (view) => view.pending.some((entry) => entry.approvalId === approvalId),
    `the pending approval on ${brain.brainId}`,
    WITHIN
  );
  yield* SpikeUi.AnswerToolApproval.make({
    input: { approvalId, threadId, decision },
  }).effect;

  const final = yield* live.until(
    (view) =>
      view.pending.length === 0 &&
      view.settled.some(
        (entry) =>
          entry.approvalId === approvalId &&
          entry.state === settledState(decision)
      ) &&
      (decision !== "accept_for_thread" ||
        view.allowedTools.includes(RUN_SHELL)),
    `the ${settledState(decision)} approval on ${brain.brainId}`,
    WITHIN
  );

  yield* pi(async () => await turn.wait(piContext));

  return {
    brain: brain.brainId,
    command,
    threadId,
    approvalId,
    effectKey: commandIdOf(tool.record.id),
    final,
    pushes: yield* live.pushes,
    tickets: (yield* SocketTickets.use(Ref.get)).length,
  };
});

const mounted = (brain: Brain, command: string, decision: ApprovalDecision) =>
  Effect.scoped(drive(brain, command, decision)).pipe(
    Effect.provide(uiFor(brain.http, brain.token))
  );

const approvalsIn = (pushes: ReadonlyArray<ThreadApprovals>) =>
  new Set(
    pushes.flatMap((view) => [
      ...view.pending.map((entry) => entry.approvalId),
      ...view.settled.map((entry) => entry.approvalId),
    ])
  );

const domainStatus = (http: string, token: string) =>
  send(
    HttpClientRequest.post(`${http}${DOMAIN_PATH}`, {
      headers: bearer(token),
    }).pipe(HttpClientRequest.bodyJsonUnsafe({}))
  ).pipe(Effect.map((response) => response.status));

describe("two DomainSqlite brains in one process", () => {
  it.live(
    "each brain's live SpikeUi view converges on its own approvals, driven at once, with no cross-talk of state, tokens or side effects",
    () =>
      Effect.gen(function* () {
        const [brainA, brainB] = yield* Effect.all(
          [bootBrain("brain-a"), bootBrain("brain-b")],
          { concurrency: "unbounded" }
        );

        assert.notStrictEqual(brainA.http, brainB.http);

        const runs = yield* Effect.all(
          [
            mounted(brainA, "echo a-first", "accept_for_thread"),
            mounted(brainA, "echo a-second", "accept_once"),
            mounted(brainB, "echo b-first", "decline"),
            mounted(brainB, "echo b-second", "accept_once"),
          ],
          { concurrency: "unbounded" }
        );
        const [aFirst, aSecond, bFirst, bSecond] = runs;

        assert.deepStrictEqual(
          runs.map((run) => run.final.settled.map((entry) => entry.state)),
          [["accepted"], ["accepted"], ["declined"], ["accepted"]]
        );
        assert.deepStrictEqual(aFirst.final.allowedTools, [RUN_SHELL]);
        assert.deepStrictEqual(aSecond.final.allowedTools, []);
        assert.deepStrictEqual(bFirst.final.allowedTools, []);
        assert.deepStrictEqual(bSecond.final.allowedTools, []);

        for (const run of runs) {
          assert.deepStrictEqual(
            [...approvalsIn(run.pushes)],
            [run.approvalId]
          );
          assert.isAtLeast(run.tickets, 1);
        }

        assert.deepStrictEqual(
          (yield* pi(
            async () => await readMarkers(brainA.markerFile)
          )).toSorted(),
          [
            `${aFirst.effectKey} ${aFirst.command}`,
            `${aSecond.effectKey} ${aSecond.command}`,
          ].toSorted()
        );
        assert.deepStrictEqual(
          yield* pi(async () => await readMarkers(brainB.markerFile)),
          [`${bSecond.effectKey} ${bSecond.command}`]
        );
        assert.strictEqual(yield* domainStatus(brainA.http, brainB.token), 401);
        assert.strictEqual(yield* domainStatus(brainB.http, brainA.token), 401);
      }).pipe(Effect.scoped),
    testLimit(60_000)
  );

  it.live(
    "revoking a device closes its open live SpikeUi socket immediately while another paired device still receives pushes",
    () =>
      Effect.gen(function* () {
        const brain = yield* bootBrain("brain-revoke");
        const secondCode = yield* brain.grants.issuePairingCode;
        const { paired: kept } = yield* pairWithCode(brain.http, secondCode);
        const conversation = yield* pi(
          async () =>
            await brain.harness.createConversation(
              {
                ownership: { kind: "ownerless" },
                agent: { model: SPIKE_MODEL },
              },
              piContext
            )
        );
        const threadId = threadIdOf(conversation.id);

        yield* pi(
          async () =>
            await conversation.submit(
              {
                type: "input",
                content: "echo revoke-live",
                requestId: "revoke-live",
              },
              piContext
            )
        );

        const parked = yield* parkedTool(brain, String(conversation.id));
        const approvalId = approvalIdOf(parked.record.id);

        const revokedContext = yield* Layer.build(
          uiFor(brain.http, brain.token)
        );
        const keptContext = yield* Layer.build(uiFor(brain.http, kept.token));
        const revokedLive = yield* watchApprovals(threadId).pipe(
          Effect.provide(revokedContext)
        );
        const keptLive = yield* watchApprovals(threadId).pipe(
          Effect.provide(keptContext)
        );

        yield* revokedLive.until(
          (view) =>
            view.pending.some((entry) => entry.approvalId === approvalId),
          "the pending approval on the device to be revoked",
          WITHIN
        );
        yield* keptLive.until(
          (view) =>
            view.pending.some((entry) => entry.approvalId === approvalId),
          "the pending approval on the second device",
          WITHIN
        );

        assert.isTrue(yield* brain.grants.revoke(brain.deviceId));

        yield* pi(
          async () => await brain.harness.abortTask(parked.record.id, piContext)
        );

        const cancelled = yield* keptLive.until(
          (view) =>
            view.settled.some(
              (entry) =>
                entry.approvalId === approvalId && entry.state === "cancelled"
            ),
          "the cancelled push on the second device",
          WITHIN
        );

        assert.deepStrictEqual(cancelled.pending, []);

        yield* Effect.sleep(Duration.millis(150));

        const revokedPushes = yield* revokedLive.pushes;

        assert.isFalse(
          revokedPushes.some((view) =>
            view.settled.some((entry) => entry.approvalId === approvalId)
          )
        );
      }).pipe(Effect.scoped),
    testLimit(60_000)
  );
});
