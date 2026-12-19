import {
  ApprovalId,
  BrainId,
  DeviceId,
  RunId,
  ThreadId,
  WorkflowId,
} from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import type { PushDelivery } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";

import { pushMessageOf } from "../src/ports/PushPortLive.ts";

const BRAIN = BrainId.make("brain-home");

const ROOT = ThreadId.make("thread-project");

const CHILD = ThreadId.make("thread-subagent");

const PushPayload = Schema.fromJsonString(
  Schema.Struct({
    kind: Schema.String,
    threadId: Schema.String,
    sourceThreadId: Schema.String,
    tag: Schema.String,
    badge: Schema.Finite,
    url: Schema.String,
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

const approvalPush = (approvalId: string, threadId: ThreadId) =>
  decodePayload(
    pushMessageOf(
      BRAIN,
      deliveryOf({
        _tag: "ApprovalWaiting",
        approvalId: ApprovalId.make(approvalId),
        threadId,
        kind: "tool_gate",
        fromChild: threadId !== ROOT,
      })
    )
  );

describe("push message", () => {
  it("names the subagent's own thread beside the root's tag", () => {
    const payload = approvalPush("approval-one", CHILD);

    assert.strictEqual(payload.sourceThreadId, CHILD);
    assert.strictEqual(payload.tag, ROOT);
    assert.strictEqual(payload.threadId, ROOT);
    assert.strictEqual(payload.badge, 2);
  });

  it("opens the waiting request on the subagent's thread of this brain", () => {
    assert.strictEqual(
      approvalPush("approval-one", CHILD).url,
      "/b/brain-home/t/thread-subagent?approval=approval-one"
    );
  });

  it("gives two requests under one root one tag and an address each", () => {
    const first = approvalPush("approval-one", CHILD);
    const second = approvalPush("approval-two", ROOT);

    assert.strictEqual(first.tag, second.tag);
    assert.strictEqual(
      second.url,
      "/b/brain-home/t/thread-project?approval=approval-two"
    );
    assert.notStrictEqual(first.url, second.url);
  });

  it("escapes the ids it puts in an address", () => {
    assert.strictEqual(
      approvalPush("call:1.a", ThreadId.make("thread:sub")).url,
      "/b/brain-home/t/thread%3Asub?approval=call%3A1.a"
    );
  });

  it("names the settled run's thread", () => {
    const payload = decodePayload(
      pushMessageOf(
        BRAIN,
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
    assert.strictEqual(payload.url, "/b/brain-home/t/thread-project");
  });

  it("opens the workflow's thread when a budget line is crossed", () => {
    const payload = decodePayload(
      pushMessageOf(
        BRAIN,
        deliveryOf({
          _tag: "BudgetLineCrossed",
          threadId: ROOT,
          workflowId: WorkflowId.make("workflow-one"),
          line: "soft",
        })
      )
    );

    assert.strictEqual(payload.url, "/b/brain-home/t/thread-project");
  });
});
