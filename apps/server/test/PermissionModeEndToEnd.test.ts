import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Permissions } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { durable } from "@cairn/harness/pi/Durable";
import { readThreadBinding } from "@cairn/harness/pi/ThreadDoc";
import { BASH } from "@cairn/harness/tools/CodingTools";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  respond,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const supervised: Permissions = { mode: "approval-required", allow: [] };

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const conversationPermissions = (brain: Brain, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* brain.pi.conversationOf(threadId);
    const binding = yield* durable(
      "read-binding",
      async (context) =>
        await readThreadBinding(brain.pi.harness, conversationId, context)
    );

    return binding.permissions;
  });

const pendingGateOf = (detail: ThreadDetail | null) =>
  Option.fromUndefinedOr(
    detail?.approvals.find(
      (line) =>
        line.approval.payload._tag === "tool_gate" &&
        line.approval.status === "pending"
    )
  );

describe("a permission mode changed after launch", () => {
  it.live(
    "asks before the next command once the composer narrows a full-access thread to Supervised",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-mode-");
        const root = path.join(dir, "project");
        const ran = path.join(root, "ran.txt");
        const projectId = ProjectId.make("p-e2e-mode");
        const threadId = ThreadId.make("t-e2e-mode");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Mode phone");

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId,
              title: Title.make("Mode change"),
              root,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              {
                threadId,
                projectId,
                launch: {
                  title: Option.none(),
                  model: Option.some(FAUX_MODEL),
                  workspace: {
                    _tag: "ProjectCheckout",
                    branch: Option.none(),
                    path: Option.none(),
                  },
                  modeCeiling: "full-access",
                  permissions: { mode: "full-access", allow: [] },
                  budget: NO_LIMIT_BUDGET,
                },
              },
              { consistency: "strong" }
            );
          })
        );
        yield* harnessIdle(brain, threadId);
        yield* withApi(brain, device.token, (api) =>
          api.SetPermissions(
            { threadId, permissions: supervised },
            { consistency: "strong" }
          )
        );

        const stored = yield* eventually(
          "the conversation to take the Supervised mode",
          conversationPermissions(brain, threadId),
          (permissions) => permissions.mode === supervised.mode
        );

        yield* respond(brain, [
          toolTurn([[BASH, { command: "touch ran.txt" }]]),
          textTurn("Touched the file."),
        ]);

        const asked = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
          { text: "Touch ran.txt." },
          bearer(device.token)
        );
        const detail = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the command to ask or to run",
            api.ThreadDetailView.get(threadId),
            (found) => Option.isSome(pendingGateOf(found)) || existsSync(ran)
          )
        );
        const pending = pendingGateOf(detail);
        const ranUnasked = existsSync(ran);

        yield* brain.stop;

        expect({
          asked: asked.status,
          stored,
          toolName: Option.map(pending, (line) =>
            line.approval.payload._tag === "tool_gate"
              ? line.approval.payload.toolName
              : null
          ),
          ranUnasked,
        }).toStrictEqual({
          asked: 202,
          stored: supervised,
          toolName: Option.some(BASH),
          ranUnasked: false,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
