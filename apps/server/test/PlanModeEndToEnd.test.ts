import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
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

const PLAN_MARK = "This thread is in plan mode";

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const conversationInteraction = (brain: Brain, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* brain.pi.conversationOf(threadId);
    const binding = yield* durable(
      "read-binding",
      async (context) =>
        await readThreadBinding(brain.pi.harness, conversationId, context)
    );

    return binding.interaction;
  });

const toolResults = (brain: Brain, threadId: ThreadId) =>
  brain.pi
    .readEntries(threadId)
    .pipe(
      Effect.map((entries) =>
        entries
          .flatMap((entry) => entry.model ?? [])
          .flatMap((message) =>
            message.role === "toolResult"
              ? message.content.flatMap((block) =>
                  block.type === "text" ? [block.text] : []
                )
              : []
          )
      )
    );

describe("plan mode end to end", () => {
  it.live(
    "blocks a command without asking while the thread plans, and runs it once plan mode is off",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-plan-");
        const root = path.join(dir, "project");
        const ran = path.join(root, "ran.txt");
        const projectId = ProjectId.make("p-e2e-plan");
        const threadId = ThreadId.make("t-e2e-plan");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Plan phone");
        const send = (text: string) =>
          postJson(
            `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
            { text },
            bearer(device.token)
          );
        const setInteraction = (interaction: "default" | "plan") =>
          withApi(brain, device.token, (api) =>
            api.SetInteractionMode(
              { threadId, interaction },
              { consistency: "strong" }
            )
          );

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId,
              title: Title.make("Plan mode"),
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
        yield* setInteraction("plan");

        const planning = yield* eventually(
          "the conversation to take plan mode",
          conversationInteraction(brain, threadId),
          (interaction) => interaction === "plan"
        );

        yield* respond(brain, [
          toolTurn([[BASH, { command: "touch ran.txt" }]]),
          textTurn("Here is the plan."),
        ]);

        const planned = yield* send("Touch ran.txt.");
        const refused = yield* eventually(
          "the command to be refused",
          toolResults(brain, threadId),
          (texts) => texts.some((text) => text.includes(PLAN_MARK))
        );

        yield* harnessIdle(brain, threadId);

        const approvals = yield* withApi(brain, device.token, (api) =>
          api.ThreadDetailView.get(threadId)
        );
        const ranWhilePlanning = existsSync(ran);

        yield* setInteraction("default");

        const acting = yield* eventually(
          "the conversation to leave plan mode",
          conversationInteraction(brain, threadId),
          (interaction) => interaction === "default"
        );

        yield* respond(brain, [
          toolTurn([[BASH, { command: "touch ran.txt" }]]),
          textTurn("Touched the file."),
        ]);

        const acted = yield* send("Now touch it.");
        const ranAfter = yield* eventually(
          "the command to run",
          Effect.sync(() => existsSync(ran)),
          (found) => found
        );

        yield* brain.stop;

        expect({
          planned: planned.status,
          planning,
          refused: refused.filter((text) => text.includes(PLAN_MARK)).length,
          approvals: approvals?.approvals.length,
          ranWhilePlanning,
          acted: acted.status,
          acting,
          ranAfter,
        }).toStrictEqual({
          planned: 202,
          planning: "plan",
          refused: 1,
          approvals: 0,
          ranWhilePlanning: false,
          acted: 202,
          acting: "default",
          ranAfter: true,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
