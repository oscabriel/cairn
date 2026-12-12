import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { durable } from "@cairn/harness/pi/Durable";
import { readThreadBinding } from "@cairn/harness/pi/ThreadDoc";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  send,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const conversationSkillsOff = (brain: Brain, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* brain.pi.conversationOf(threadId);
    const binding = yield* durable(
      "read-binding",
      async (context) =>
        await readThreadBinding(brain.pi.harness, conversationId, context)
    );

    return binding.disabledSkills;
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => ["unread"]));

describe("tool switches end to end", () => {
  it.live(
    "records a thread's switched off skills, carries them to its conversation, lists its tools, and says when another brain runs the thread",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-switches-");
        const root = path.join(dir, "project");
        const projectId = ProjectId.make("p-e2e-switches");
        const threadId = ThreadId.make("t-e2e-switches");
        const onPeer = ThreadId.make("t-e2e-switches-on-peer");
        const peerRoot = path.join(dir, "peer-project");
        const peerProjectId = ProjectId.make("p-e2e-switches-peer");
        const dataDir = path.join(dir, "brain");

        mkdirSync(root);
        mkdirSync(peerRoot);
        mkdirSync(dataDir);
        writeFileSync(
          path.join(dataDir, "placements.json"),
          JSON.stringify({ [onPeer]: "brain-switches-peer" })
        );

        const brain = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(brain, "Switches phone");
        const toolsOf = (id: string) =>
          send(`${brain.server.baseUrl}/api/threads/${id}/tools`, {
            headers: bearer(device.token),
          });

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId,
              title: Title.make("Switches"),
              root,
              isScratch: false,
            });
            yield* api.AddProject({
              projectId: peerProjectId,
              title: Title.make("Switches on a peer"),
              root: peerRoot,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              {
                threadId: onPeer,
                projectId: peerProjectId,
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

        yield* eventually(
          "the thread's conversation to open",
          conversationSkillsOff(brain, threadId),
          (skills) => skills.length === 0
        );

        const recorded = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* eventually(
              "the thread to be launched",
              api.ThreadDetailView.get(threadId),
              (detail) =>
                detail !== null &&
                detail.thread._tag === "Thread" &&
                detail.thread.launched
            );
            yield* api.SetToolSwitches(
              {
                threadId,
                toolSwitches: { disabledSkills: ["review", "deploy"] },
              },
              { consistency: "strong" }
            );

            return yield* api.ThreadDetailView.get(threadId);
          })
        );

        const carried = yield* eventually(
          "the conversation to take the switches",
          conversationSkillsOff(brain, threadId),
          (skills) => skills.length === 2
        );
        const listed = yield* toolsOf(threadId);
        const unknown = yield* toolsOf("t-e2e-no-such-thread");
        const peerListed = yield* toolsOf(onPeer);

        yield* brain.stop;

        expect({
          recorded:
            recorded?.thread._tag === "Thread"
              ? recorded.thread.toolSwitches
              : undefined,
          carried,
          listed,
          unknown: unknown.status,
          peerListed,
        }).toStrictEqual({
          recorded: { disabledSkills: ["deploy", "review"] },
          carried: ["deploy", "review"],
          listed: { status: 200, body: { skills: [], runsOnPeer: false } },
          unknown: 404,
          peerListed: { status: 200, body: { skills: [], runsOnPeer: true } },
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
