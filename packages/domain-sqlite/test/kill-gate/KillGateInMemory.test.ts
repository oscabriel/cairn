import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as Domain from "@alchemy.run/domain";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { Harness, TaskInspection } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { Socket } from "effect/socket";

import {
  ADMITTED_DEVICE,
  AuthDescriptor,
  DeviceGrants,
  DOMAIN_PATH,
  PairResponse,
  SpikeServerUrl,
  WsHello,
  WsTicketResponse,
} from "./SpikeAuth.ts";
import {
  bearer,
  issueWsTicket,
  PWA_ORIGIN,
  send,
  SpikeUi,
  uiFor,
  upgradeStatus,
  viewOf,
} from "./SpikeClient.ts";
import {
  Approval,
  PiSignalPort,
  SignalOutcome,
  StartSubagent,
  SubagentId,
  SubagentSettled,
  Thread,
  ThreadId,
} from "./SpikeModel.ts";
import type { ApprovalId } from "./SpikeModel.ts";
import {
  approvalIdOf,
  commandIdOf,
  piContext,
  PiSignalPortLive,
  readMarkers,
  RUN_SHELL,
  SPIKE_MODEL,
  settledOrFailed,
  SpikePiHarness,
  threadIdOf,
} from "./SpikePiHarness.ts";
import { spikeWorld } from "./SpikeWorld.ts";
import type { SpikeWorldOptions } from "./SpikeWorld.ts";

const FOREIGN_ORIGIN = "https://elsewhere.example.test";

const WITHIN = Duration.seconds(10);

const POLL = Duration.millis(20);

const worldWith = (
  options: Pick<SpikeWorldOptions, "wsTicketTtlMillis" | "signalPort"> = {}
) =>
  Layer.unwrap(
    Effect.acquireRelease(
      Effect.sync(() =>
        mkdtempSync(path.join(os.tmpdir(), "cairn-kill-gate-"))
      ),
      (dir) =>
        Effect.sync(() => {
          rmSync(dir, { recursive: true, force: true });
        })
    ).pipe(
      Effect.map((dataDir) =>
        spikeWorld({
          platform: Domain.InMemory,
          dataDir,
          brainId: "home-kill-gate",
          allowedOrigins: [PWA_ORIGIN],
          ...options,
        })
      )
    )
  );

const World = worldWith();

const SHORT_TICKET_MILLIS = 150;

const ADMITTED_WITHOUT_READ = 400;

const SIGNAL_FAULTS = 3;

class SignalAttempts extends Context.Service<SignalAttempts, Ref.Ref<number>>()(
  "cairn/domain-sqlite/kill-gate/SignalAttempts"
) {}

const faultySignalPort = Layer.effect(
  PiSignalPort,
  Effect.gen(function* () {
    const live = yield* PiSignalPort;
    const attempts = yield* SignalAttempts;

    return PiSignalPort.of({
      signalApproval: (toolTaskId, approvalId, decision) =>
        Ref.updateAndGet(attempts, (count) => count + 1).pipe(
          Effect.flatMap((attempt) =>
            attempt <= SIGNAL_FAULTS
              ? settledOrFailed(toolTaskId)("not_found")
              : live.signalApproval(toolTaskId, approvalId, decision)
          )
        ),
    });
  })
).pipe(Layer.provide(PiSignalPortLive));

const attemptsLayer = Layer.effect(SignalAttempts, Ref.make(0));

const FaultyWorld = worldWith({
  signalPort: faultySignalPort.pipe(Layer.provide(attemptsLayer)),
}).pipe(Layer.provideMerge(attemptsLayer));

const eventually = Effect.fnUntraced(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
  check: (value: A) => boolean,
  what: string
) {
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(WITHIN);
  let value = yield* read;

  while (!check(value)) {
    if ((yield* Clock.currentTimeMillis) > deadline) {
      return yield* Effect.die(`${what} did not hold within 10 seconds`);
    }

    yield* Effect.sleep(POLL);
    value = yield* read;
  }

  return value;
});

const pi = <A>(run: () => Promise<A>) => Effect.promise(run);

const sleepingTool = (harness: Harness) =>
  eventually(
    pi(async () => await harness.inspect(piContext)).pipe(
      Effect.map((inspection) =>
        Option.fromUndefinedOr(
          inspection.tasks.find(
            (task: TaskInspection) =>
              task.state.kind === "sleeping" && task.record.kind === "pi.tool"
          )
        )
      )
    ),
    Option.isSome,
    "a parked run_shell call"
  ).pipe(Effect.map(Option.getOrThrow));

const startConversation = (harness: Harness) =>
  pi(
    async () =>
      await harness.createConversation(
        { ownership: { kind: "ownerless" }, agent: { model: SPIKE_MODEL } },
        piContext
      )
  );

const runShellCall = (command: string) =>
  fauxAssistantMessage(fauxToolCall(RUN_SHELL, { command }), {
    stopReason: "toolUse",
  });

const pairDevice = Effect.gen(function* () {
  const urls = yield* SpikeServerUrl;
  const grants = yield* DeviceGrants;
  const descriptorResponse = yield* send(
    HttpClientRequest.get(`${urls.http}/api/auth/descriptor`, {
      headers: { origin: PWA_ORIGIN },
    })
  );
  const descriptor =
    yield* HttpClientResponse.schemaBodyJson(AuthDescriptor)(
      descriptorResponse
    );
  const code = yield* grants.issuePairingCode;
  const paired = yield* send(
    HttpClientRequest.post(`${urls.http}/api/auth/pair`, {
      headers: { origin: PWA_ORIGIN },
    }).pipe(HttpClientRequest.bodyJsonUnsafe({ code, label: "iPhone" }))
  ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(PairResponse)));

  const reused = yield* send(
    HttpClientRequest.post(`${urls.http}/api/auth/pair`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ code, label: "attacker" })
    )
  );

  assert.strictEqual(reused.status, 401);

  return { descriptor, paired, descriptorResponse };
});

const approvalState = Effect.fnUntraced(function* (approvalId: ApprovalId) {
  const approvals = yield* Approval;

  return yield* approvals.get(approvalId);
});

describe("the kill-gate spike on Domain.InMemory and pi-durable 1.8", () => {
  it.live(
    "parks run_shell for approval, takes the answer from a paired cross-origin client, runs it once, and allows it for the thread",
    () =>
      Effect.gen(function* () {
        const { harness, faux, markerFile } = yield* SpikePiHarness;
        const urls = yield* SpikeServerUrl;

        faux.setResponses([
          runShellCall("echo first"),
          fauxAssistantMessage("The first command ran."),
          runShellCall("echo second"),
          fauxAssistantMessage("The second command ran."),
        ]);

        const conversation = yield* startConversation(harness);
        const threadId = threadIdOf(conversation.id);
        const first = yield* pi(
          async () =>
            await conversation.submit(
              { type: "input", content: "Run it.", requestId: "first" },
              piContext
            )
        );

        const parked = yield* sleepingTool(harness);

        assert.strictEqual(parked.record.restarts ?? 0, 0);
        assert.strictEqual(parked.record.state.status, "sleeping");

        const approvalId = approvalIdOf(parked.record.id);

        const { descriptor, paired, descriptorResponse } = yield* pairDevice;

        assert.deepStrictEqual(descriptor.authModes, [
          "pairing-code",
          "bearer-access-token",
          "ws-ticket",
        ]);
        assert.strictEqual(
          descriptorResponse.headers["access-control-allow-origin"],
          PWA_ORIGIN
        );

        const anonymous = yield* send(
          HttpClientRequest.post(`${urls.http}${DOMAIN_PATH}`, {
            headers: { origin: PWA_ORIGIN },
          }).pipe(HttpClientRequest.bodyJsonUnsafe({}))
        );

        assert.strictEqual(anonymous.status, 401);

        const asking = yield* eventually(
          viewOf(urls.http, paired.token, threadId),
          (view) => (view?.pending.length ?? 0) === 1,
          "the pending approval in ThreadApprovalsView"
        );

        assert.deepStrictEqual(asking?.pending, [
          {
            approvalId,
            toolTaskId: Number(parked.record.id),
            toolName: RUN_SHELL,
          },
        ]);
        assert.deepStrictEqual(
          yield* pi(async () => await readMarkers(markerFile)),
          []
        );

        const answered = yield* SpikeUi.AnswerToolApproval.make({
          input: { approvalId, threadId, decision: "accept_for_thread" },
        }).effect.pipe(Effect.provide(uiFor(urls.http, paired.token)));

        assert.strictEqual(answered.commits.length, 2);

        const settled = yield* pi(async () => await first.wait(piContext));

        assert.strictEqual(settled.status, "done");

        const afterFirst = yield* pi(async () => await readMarkers(markerFile));

        assert.deepStrictEqual(afterFirst, [
          `${commandIdOf(parked.record.id)} echo first`,
        ]);

        const threads = yield* Thread;
        const thread = yield* threads.get(threadId);

        assert.deepStrictEqual(thread.permissions.allow, [RUN_SHELL]);

        const second = yield* pi(
          async () =>
            await conversation.submit(
              { type: "input", content: "Again.", requestId: "second" },
              piContext
            )
        );
        const secondSettled = yield* pi(
          async () => await second.wait(piContext)
        );

        assert.strictEqual(secondSettled.status, "done");

        const afterSecond = yield* pi(
          async () => await readMarkers(markerFile)
        );

        assert.strictEqual(afterSecond.length, 2);
        assert.isTrue(afterSecond[1]?.endsWith(" echo second"));

        const final = yield* eventually(
          viewOf(urls.http, paired.token, threadId),
          (view) => (view?.allowedTools.length ?? 0) === 1,
          "run_shell allowed in ThreadApprovalsView"
        );

        assert.deepStrictEqual(final?.pending, []);
        assert.deepStrictEqual(final?.settled, [
          { approvalId, toolName: RUN_SHELL, state: "accepted" },
        ]);
        assert.deepStrictEqual(final?.allowedTools, [RUN_SHELL]);
        assert.strictEqual(faux.getPendingResponseCount(), 0);
      }).pipe(Effect.provide(World))
  );

  it.live("stopping a parked run_shell cancels its approval", () =>
    Effect.gen(function* () {
      const { harness, faux, markerFile } = yield* SpikePiHarness;

      faux.setResponses([runShellCall("rm -rf build")]);

      const conversation = yield* startConversation(harness);

      yield* pi(
        async () =>
          await conversation.submit(
            { type: "input", content: "Clean.", requestId: "clean" },
            piContext
          )
      );

      const parked = yield* sleepingTool(harness);
      const approvalId = approvalIdOf(parked.record.id);

      assert.strictEqual((yield* approvalState(approvalId))._tag, "Requested");

      yield* pi(
        async () => await harness.abortTask(parked.record.id, piContext)
      );

      const cancelled = yield* eventually(
        approvalState(approvalId),
        (approval) =>
          approval._tag === "Requested" && approval.state === "cancelled",
        "the cancelled approval"
      );

      assert.strictEqual(cancelled._tag, "Requested");
      assert.deepStrictEqual(
        yield* pi(async () => await readMarkers(markerFile)),
        []
      );
    }).pipe(Effect.provide(World))
  );

  it.live(
    "a WebSocket ticket opens one socket, once, and CORS answers only the paired client's origin",
    () =>
      Effect.gen(function* () {
        const urls = yield* SpikeServerUrl;
        const { paired } = yield* pairDevice;

        const preflight = yield* send(
          HttpClientRequest.options(`${urls.http}${DOMAIN_PATH}`, {
            headers: {
              origin: PWA_ORIGIN,
              "access-control-request-method": "POST",
              "access-control-request-headers": "authorization,content-type",
            },
          })
        );

        assert.strictEqual(preflight.status, 204);
        assert.strictEqual(
          preflight.headers["access-control-allow-origin"],
          PWA_ORIGIN
        );
        assert.include(
          preflight.headers["access-control-allow-headers"] ?? "",
          "authorization"
        );

        const foreign = yield* send(
          HttpClientRequest.get(`${urls.http}/api/auth/descriptor`, {
            headers: { origin: FOREIGN_ORIGIN },
          })
        );

        assert.isUndefined(foreign.headers["access-control-allow-origin"]);

        const anonymousTicket = yield* send(
          HttpClientRequest.post(`${urls.http}/api/auth/ws-ticket`)
        );

        assert.strictEqual(anonymousTicket.status, 401);

        const { ticket } = yield* send(
          HttpClientRequest.post(`${urls.http}/api/auth/ws-ticket`, {
            headers: bearer(paired.token),
          })
        ).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(WsTicketResponse))
        );

        const ticketUrl = `${urls.ws}/api/ws?ticket=${encodeURIComponent(ticket)}`;

        const hello = yield* Effect.scoped(
          Effect.gen(function* () {
            const socket = yield* Socket.makeWebSocket(ticketUrl);
            const pull = yield* Socket.readerString(socket);
            const [frame] = yield* pull;

            return yield* Schema.decodeEffect(Schema.fromJsonString(WsHello))(
              frame
            );
          })
        ).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal));

        assert.strictEqual(hello.deviceId, paired.deviceId);

        assert.strictEqual(yield* upgradeStatus(ticketUrl), 401);
        assert.strictEqual(yield* upgradeStatus(`${urls.http}/api/ws`), 401);
      }).pipe(Effect.provide(World))
  );

  it.live(
    "a live read upgrade on the domain path needs a fresh ticket: missing, reused and expired tickets get exactly 401",
    () =>
      Effect.gen(function* () {
        const urls = yield* SpikeServerUrl;
        const { paired } = yield* pairDevice;
        const domainUpgrade = (ticket: string) =>
          upgradeStatus(
            `${urls.http}${DOMAIN_PATH}?ticket=${encodeURIComponent(ticket)}`
          );

        assert.strictEqual(
          yield* upgradeStatus(`${urls.http}${DOMAIN_PATH}`),
          401
        );

        const fresh = yield* issueWsTicket(urls.http, paired.token);

        assert.strictEqual(
          yield* domainUpgrade(fresh.ticket),
          ADMITTED_WITHOUT_READ
        );
        assert.strictEqual(yield* domainUpgrade(fresh.ticket), 401);

        const stale = yield* issueWsTicket(urls.http, paired.token);

        yield* Effect.sleep(Duration.millis(SHORT_TICKET_MILLIS * 2));

        assert.strictEqual(yield* domainUpgrade(stale.ticket), 401);
        assert.strictEqual(yield* domainUpgrade("never-issued"), 401);
      }).pipe(
        Effect.provide(worldWith({ wsTicketTtlMillis: SHORT_TICKET_MILLIS }))
      )
  );

  it.live(
    "a revoked device is refused at once: its token, its new tickets and a ticket it already holds all get 401",
    () =>
      Effect.gen(function* () {
        const urls = yield* SpikeServerUrl;
        const grants = yield* DeviceGrants;
        const { paired } = yield* pairDevice;
        const threadId = ThreadId.make("thread-revoked");

        assert.isNull(yield* viewOf(urls.http, paired.token, threadId));

        const held = yield* issueWsTicket(urls.http, paired.token);

        assert.isTrue(yield* grants.revoke(paired.deviceId));

        const read = yield* send(
          HttpClientRequest.post(`${urls.http}${DOMAIN_PATH}`, {
            headers: bearer(paired.token),
          }).pipe(HttpClientRequest.bodyJsonUnsafe({}))
        );

        assert.strictEqual(read.status, 401);

        const ticket = yield* send(
          HttpClientRequest.post(`${urls.http}/api/auth/ws-ticket`, {
            headers: bearer(paired.token),
          })
        );

        assert.strictEqual(ticket.status, 401);
        assert.strictEqual(
          yield* upgradeStatus(
            `${urls.http}${DOMAIN_PATH}?ticket=${encodeURIComponent(held.ticket)}`
          ),
          401
        );
      }).pipe(Effect.provide(World))
  );

  it.live(
    "an admission header a client forges is stripped and refused, even one sealed for a paired device",
    () =>
      Effect.gen(function* () {
        const urls = yield* SpikeServerUrl;
        const grants = yield* DeviceGrants;
        const { paired } = yield* pairDevice;
        const forged = yield* send(
          HttpClientRequest.post(`${urls.http}${DOMAIN_PATH}`, {
            headers: {
              origin: PWA_ORIGIN,
              [ADMITTED_DEVICE]: grants.admit({ deviceId: paired.deviceId }),
            },
          }).pipe(HttpClientRequest.bodyJsonUnsafe({}))
        );

        assert.strictEqual(forged.status, 401);
      }).pipe(Effect.provide(World))
  );

  it.live(
    "an approval signal pi-durable does not take is retried, not dropped: the tool runs once after the faults pass",
    () =>
      Effect.gen(function* () {
        const { harness, faux, markerFile } = yield* SpikePiHarness;
        const urls = yield* SpikeServerUrl;
        const attempts = yield* SignalAttempts;

        faux.setResponses([
          runShellCall("echo retried"),
          fauxAssistantMessage("The command ran."),
        ]);

        const conversation = yield* startConversation(harness);
        const threadId = threadIdOf(conversation.id);
        const turn = yield* pi(
          async () =>
            await conversation.submit(
              { type: "input", content: "Run it.", requestId: "retried" },
              piContext
            )
        );
        const parked = yield* sleepingTool(harness);
        const approvalId = approvalIdOf(parked.record.id);
        const { paired } = yield* pairDevice;

        yield* eventually(
          viewOf(urls.http, paired.token, threadId),
          (view) => (view?.pending.length ?? 0) === 1,
          "the pending approval"
        );
        yield* SpikeUi.AnswerToolApproval.make({
          input: { approvalId, threadId, decision: "accept_once" },
        }).effect.pipe(Effect.provide(uiFor(urls.http, paired.token)));

        const settled = yield* pi(async () => await turn.wait(piContext));

        assert.strictEqual(settled.status, "done");
        assert.strictEqual(yield* Ref.get(attempts), SIGNAL_FAULTS + 1);
        assert.deepStrictEqual(
          yield* pi(async () => await readMarkers(markerFile)),
          [`${commandIdOf(parked.record.id)} echo retried`]
        );
      }).pipe(Effect.provide(FaultyWorld))
  );

  it.effect(
    "only delivered, duplicate and closed settle an approval signal; invalid and not_found fail so the inbox retries",
    () =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(
          SignalOutcome.literals,
          (outcome) =>
            settledOrFailed(7)(outcome).pipe(
              Effect.match({
                onSuccess: () => [outcome, "settled"],
                onFailure: (failed) => [outcome, failed._tag],
              })
            )
        );

        assert.deepStrictEqual(outcomes, [
          ["delivered", "settled"],
          ["duplicate", "settled"],
          ["invalid", "PiSignalFailed"],
          ["closed", "settled"],
          ["not_found", "PiSignalFailed"],
        ]);
      })
  );

  it.live(
    "a StartSubagent saga waits on its deferred and finishes once signalled",
    () =>
      Effect.gen(function* () {
        const subagents = yield* StartSubagent;
        const key = SubagentId.make("subagent-1");
        const threadId = ThreadId.make("thread-parent");
        const run = yield* subagents.start(key, {
          threadId,
          task: "Look around.",
        });

        yield* eventually(
          run.status,
          (status) => status._tag === "Running",
          "the running saga"
        );

        yield* subagents.get(key).signal(SubagentSettled, "answered");

        const result = yield* run.result;

        assert.deepStrictEqual(result, {
          childThreadId: `${threadId}/subagent/${key}`,
          outcome: "answered",
        });
      }).pipe(Effect.provide(World))
  );
});
