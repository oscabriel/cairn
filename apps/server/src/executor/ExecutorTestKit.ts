import type { ApprovalStatus } from "@cairn/protocol/Policy";
import { Duration, Effect, Layer, Option } from "effect";

import type {
  ApprovalRequest,
  ApprovalSettlement,
  ApprovalLedger,
} from "../approvals/ApprovalLedger.ts";
import { UNDECIDED } from "../approvals/ApprovalLedger.ts";
import type { ApprovalRecord } from "../brain/CairnDocs.ts";
import { ServerConfig } from "../Config.ts";
import { ExecutorGrant } from "./ExecutorGrant.ts";
import {
  CONNECT_TIMEOUT,
  ExecutorLink,
  ExecutorLinkOptions,
  RECHECK_INTERVAL,
  SIGN_IN_TIMEOUT,
} from "./ExecutorLink.ts";
import type { FakeExecutorHandle } from "./FakeExecutor.ts";

export const TEST_ORIGIN = "http://127.0.0.1:9";

export interface MemoryLedger {
  readonly ledger: ApprovalLedger;
  readonly record: () => Option.Option<ApprovalRecord>;
}

export const memoryLedger = (options: {
  readonly prior: Option.Option<"started" | "done">;
  readonly answer: ApprovalStatus;
}): MemoryLedger => {
  let current = Option.none<ApprovalRecord>();

  const update = (apply: (record: ApprovalRecord) => ApprovalRecord) =>
    Effect.sync(() => {
      current = Option.map(current, apply);
    });

  const ask = (request: ApprovalRequest) =>
    Effect.sync(() => {
      if (Option.isNone(current)) {
        current = Option.some({
          id: "call-1",
          toolTaskId: 1,
          tool: request.tool,
          kind: request.kind,
          summary: request.summary,
          status: Option.isSome(request.acceptedBy) ? "accepted" : "pending",
          askedAt: 0,
          expiresAt: request.ttlMillis,
          answeredAt: Option.isSome(request.acceptedBy) ? 0 : null,
          run: Option.getOrNull(options.prior),
          executorRequestId: null,
          ...UNDECIDED,
          payload: Option.getOrNull(request.payload),
          decidedBy: Option.match(request.acceptedBy, {
            onNone: () => null,
            onSome: (mode) => ({ kind: "mode" as const, mode }),
          }),
        });
      }

      return Option.getOrThrow(current);
    });

  const begin = Effect.sync(() => {
    const before = Option.flatMap(current, (record) =>
      Option.fromNullOr(record.run)
    );

    current = Option.map(current, (record) => ({
      ...record,
      run: record.run ?? "started",
    }));

    return before;
  });

  const settlement: ApprovalSettlement = {
    status: options.answer,
    decidedBy: Option.some({ kind: "user" }),
    reason: Option.none(),
  };

  const awaitSettlement = update((record) => ({
    ...record,
    status: options.answer,
    decidedBy: { kind: "user" },
  })).pipe(Effect.as(settlement));

  return {
    ledger: {
      approvalId: "call-1",
      ask,
      awaitAnswer: Effect.as(awaitSettlement, options.answer),
      awaitSettlement,
      begin,
      noteExecutorRequest: (requestId) =>
        update((record) => ({ ...record, executorRequestId: requestId })),
      finish: update((record) => ({ ...record, run: "done" })),
    },
    record: () => current,
  };
};

export const firstAttempt = () =>
  memoryLedger({ prior: Option.none(), answer: "accepted" });

export const fakeLink = (
  fake: FakeExecutorHandle,
  options: {
    readonly grant?: Option.Option<
      ReturnType<FakeExecutorHandle["issueGrant"]>
    >;
    readonly pingInterval?: Duration.Duration;
    readonly connectTimeout?: Duration.Duration;
    readonly signInTimeout?: Duration.Duration;
    readonly recheckInterval?: Duration.Duration;
    readonly grantStore?: (
      memory: Layer.Layer<ExecutorGrant>
    ) => Layer.Layer<ExecutorGrant>;
  } = {}
) =>
  ExecutorLink.layerNoDeps.pipe(
    Layer.provide(
      (options.grantStore ?? ((memory) => memory))(
        ExecutorGrant.layerMemory(
          options.grant ?? Option.some(fake.issueGrant())
        )
      )
    ),
    Layer.provide(ServerConfig.layerWith({ origin: TEST_ORIGIN })),
    Layer.provide(
      Layer.succeed(ExecutorLinkOptions, {
        pingInterval: options.pingInterval ?? Duration.seconds(15),
        connectTimeout: options.connectTimeout ?? CONNECT_TIMEOUT,
        signInTimeout: options.signInTimeout ?? SIGN_IN_TIMEOUT,
        recheckInterval: options.recheckInterval ?? RECHECK_INTERVAL,
      })
    )
  );
