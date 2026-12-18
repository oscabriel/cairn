import { readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue } from "effect";

import { WRITE_FILE } from "../src/tools/CodingTools.ts";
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

describe("ApprovalGate and Always allow", () => {
  it.effect(
    "runs a tool allowed always unasked for the rest of the thread",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_gate_always");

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
        yield* pi.submitTurn({
          threadId,
          requestId: request("req_1"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("write a"),
          attachments: [],
        });

        const asked = yield* Queue.take(kit.approvals.requests);

        yield* pi.signalApproval({
          threadId,
          approvalId: asked.approvalId,
          key: request("sig_always"),
          signal: {
            _tag: "Answered",
            kind: "tool_gate",
            answer: {
              _tag: "tool_gate",
              decision: "accept_always",
              note: Option.none(),
              refusedReadOnly: false,
            },
          },
        });
        yield* pi.waitForIdle(threadId);
        yield* runTurn(pi, threadId, "req_2", "write b");

        assert.deepStrictEqual(
          {
            a: readFileSync(path.join(kit.dir, "a.txt"), "utf-8"),
            b: readFileSync(path.join(kit.dir, "b.txt"), "utf-8"),
            asked: yield* Queue.size(kit.approvals.requests),
          },
          { a: "a", b: "b", asked: 0 }
        );
      }).pipe(Effect.scoped)
  );
});
