import { ApprovalId, DeviceId, RunId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import type { PushDelivery } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";

import { pushMessageOf } from "../src/ports/PushPortLive.ts";

const ROOT = ThreadId.make("thread-project");

const CHILD = ThreadId.make("thread-subagent");

const PushPayload = Schema.fromJsonString(
  Schema.Struct({
    kind: Schema.String,
    threadId: Schema.String,
    sourceThreadId: Schema.String,
    tag: Schema.String,
    badge: Schema.Finite,
  })
);

const decodePayload = Schema.decodeSync(PushPayload);

const deliveryOf = (intent: PushDelivery["intent"]): PushDelivery => ({
  dedupeKey: RequestId.make("push-one"),
  deviceIds: [DeviceId.make("device-phone")],
  groupThreadId: ROOT,
  badge: 2,
  intent,
});

describe("push message", () => {
  it("names the subagent's own thread beside the root's tag", () => {
    const payload = decodePayload(
      pushMessageOf(
        deliveryOf({
          _tag: "ApprovalWaiting",
          approvalId: ApprovalId.make("approval-one"),
          threadId: CHILD,
          kind: "tool_gate",
          fromChild: true,
        })
      )
    );

    assert.strictEqual(payload.sourceThreadId, CHILD);
    assert.strictEqual(payload.tag, ROOT);
    assert.strictEqual(payload.threadId, ROOT);
    assert.strictEqual(payload.badge, 2);
  });

  it("names the settled run's thread", () => {
    const payload = decodePayload(
      pushMessageOf(
        deliveryOf({
          _tag: "RunSettled",
          threadId: ROOT,
          runId: RunId.make("run-one"),
          outcome: "completed",
        })
      )
    );

    assert.strictEqual(payload.kind, "RunSettled");
    assert.strictEqual(payload.sourceThreadId, ROOT);
  });
});
