import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import type { ApprovalSignal } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue } from "effect";

import { durable } from "../src/pi/Durable.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { readThreadBinding } from "../src/pi/ThreadDoc.ts";
import { BASH, WRITE_FILE } from "../src/tools/CodingTools.ts";
import {
  permissionsOf,
  request,
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";

const accepted = (
  decision: "accept_once" | "accept_for_thread"
): ApprovalSignal => ({
  _tag: "Answered",
  kind: "tool_gate",
  answer: {
    _tag: "tool_gate",
    decision,
    note: Option.none(),
    refusedReadOnly: false,
  },
});

const permissionsIn = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId
) {
  const conversationId = yield* pi.conversationOf(threadId);
  const binding = yield* durable(
    "read-binding",
    async (context) =>
      await readThreadBinding(pi.harness, conversationId, context)
  );

  return binding.permissions;
});

const writeTurn = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  file: string
) =>
  pi.submitTurn({
    threadId,
    requestId: request(`req_${file}`),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some(`write ${file}`),
    attachments: [],
  });

describe("thread permissions", () => {
  it.effect(
    "asks before the next gated call once a launched thread's mode narrows",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, port } = yield* kit.current;
        const threadId = thread("thr_narrowed");

        yield* pi.createConversation(
          specOf(threadId, kit.dir, permissionsOf("full-access"), "subagent")
        );
        yield* port.setPermissions({
          threadId,
          permissions: permissionsOf("approval-required"),
        });

        const stored = yield* permissionsIn(pi, threadId);

        kit.faux.setResponses([
          toolTurn([[WRITE_FILE, { path: "narrowed.txt", content: "n" }]]),
          textTurn("written"),
        ]);
        yield* writeTurn(pi, threadId, "narrowed.txt");

        const asked = yield* Queue.take(kit.approvals.requests);

        assert.deepStrictEqual(stored, permissionsOf("approval-required"));
        assert.strictEqual(asked.toolName, WRITE_FILE);
        assert.isFalse(existsSync(path.join(kit.dir, "narrowed.txt")));
      }).pipe(Effect.scoped)
  );

  it.effect(
    "asks before the next call of a running turn once the mode narrows",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, port } = yield* kit.current;
        const threadId = thread("thr_narrowed_mid_turn");

        yield* pi.createConversation(
          specOf(
            threadId,
            kit.dir,
            permissionsOf("auto-accept-edits"),
            "subagent"
          )
        );
        kit.faux.setResponses([
          toolTurn([[BASH, { command: "echo first" }]]),
          toolTurn([[WRITE_FILE, { path: "second.txt", content: "s" }]]),
          textTurn("done"),
        ]);
        yield* writeTurn(pi, threadId, "second.txt");

        const first = yield* Queue.take(kit.approvals.requests);

        yield* port.setPermissions({
          threadId,
          permissions: permissionsOf("approval-required"),
        });
        yield* pi.signalApproval({
          threadId,
          approvalId: first.approvalId,
          key: request("sig_first"),
          signal: accepted("accept_once"),
        });

        const second = yield* Queue.take(kit.approvals.requests);

        assert.deepStrictEqual(
          [first.toolName, second.toolName],
          [BASH, WRITE_FILE]
        );
        assert.isFalse(existsSync(path.join(kit.dir, "second.txt")));
      }).pipe(Effect.scoped)
  );

  it.effect(
    "keeps a tool the gate allowed for the thread when the mode changes",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, port } = yield* kit.current;
        const threadId = thread("thr_kept_allow");

        yield* pi.createConversation(
          specOf(
            threadId,
            kit.dir,
            permissionsOf("approval-required"),
            "subagent"
          )
        );
        kit.faux.setResponses([
          toolTurn([[WRITE_FILE, { path: "a.txt", content: "a" }]]),
          textTurn("first"),
          toolTurn([[WRITE_FILE, { path: "b.txt", content: "b" }]]),
          textTurn("second"),
        ]);
        yield* writeTurn(pi, threadId, "a.txt");

        const asked = yield* Queue.take(kit.approvals.requests);

        yield* pi.signalApproval({
          threadId,
          approvalId: asked.approvalId,
          key: request("sig_kept"),
          signal: accepted("accept_for_thread"),
        });
        yield* pi.waitForIdle(threadId);
        yield* port.setPermissions({
          threadId,
          permissions: permissionsOf("approval-required", ["bash"]),
        });

        assert.deepStrictEqual(
          yield* permissionsIn(pi, threadId),
          permissionsOf("approval-required", ["bash", WRITE_FILE])
        );

        yield* runTurn(pi, threadId, "req_b", "write b");

        assert.strictEqual(
          readFileSync(path.join(kit.dir, "b.txt"), "utf-8"),
          "b"
        );
        assert.strictEqual(yield* Queue.size(kit.approvals.requests), 0);
      }).pipe(Effect.scoped)
  );

  it.effect("refuses to set permissions on a thread with no conversation", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { port } = yield* kit.current;
      const error = yield* Effect.flip(
        port.setPermissions({
          threadId: thread("thr_never_opened"),
          permissions: permissionsOf("approval-required"),
        })
      );

      assert.deepStrictEqual(
        {
          tag: error._tag,
          operation: error.operation,
          retryable: error.retryable,
        },
        { tag: "HarnessFailed", operation: "permissions", retryable: false }
      );
    }).pipe(Effect.scoped)
  );
});
