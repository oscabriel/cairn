import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { ApprovalId, BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { REPORT_TOOL, SUBAGENT_SPAWN_TOOL } from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Permissions } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { durable } from "@cairn/harness/pi/Durable";
import { readThreadBinding } from "@cairn/harness/pi/ThreadDoc";
import { BASH } from "@cairn/harness/tools/CodingTools";
import { describe, expect, it } from "@effect/vitest";
import { Array, Effect, Option } from "effect";

import {
  answerEach,
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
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
  Array.findFirst(detail?.approvals ?? [], (line) =>
    line.approval.payload._tag === "tool_gate" &&
    line.approval.status === "pending"
      ? Option.some(line.approval.payload.toolName)
      : Option.none()
  );

const pendingGateIdOf = (detail: ThreadDetail | null) =>
  Array.findFirst(detail?.approvals ?? [], (line) =>
    line.approval.payload._tag === "tool_gate" &&
    line.approval.status === "pending"
      ? Option.some<string>(line.approvalId)
      : Option.none()
  );

const readOnly: Permissions = { mode: "read-only", allow: [] };

const firstChildOf = (detail: ThreadDetail | null) =>
  Option.fromUndefinedOr(detail?.children[0]?.threadId);

describe("a permission mode changed after launch", () => {
  it.live(
    "asks before a subagent's next command once the composer narrows it from full access to Supervised",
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
        const send = (to: ThreadId, text: string) =>
          postJson(
            `${brain.server.baseUrl}/api/threads/${to}/messages`,
            { text },
            bearer(device.token)
          );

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
        yield* answerEach(brain, (asked) => {
          if (!asked.offers(REPORT_TOOL)) {
            return Option.contains(asked.lastUserText, "Start a helper.")
              ? toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    { title: "Helper", task: "Wait for the user." },
                  ],
                ])
              : textTurn("Noted.");
          }

          if (asked.answers(BASH)) {
            return textTurn("Touched the file.");
          }

          return Option.contains(asked.lastUserText, "Touch ran.txt.")
            ? toolTurn([[BASH, { command: "touch ran.txt" }]])
            : textTurn("Waiting.");
        });

        const started = yield* send(threadId, "Start a helper.");
        const child = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the project thread to start a subagent",
            api.ThreadDetailView.get(threadId).pipe(Effect.map(firstChildOf)),
            Option.isSome
          )
        ).pipe(Effect.map(Option.getOrThrow));

        yield* harnessIdle(brain, child);
        yield* withApi(brain, device.token, (api) =>
          api.SetPermissions({ threadId: child, permissions: supervised })
        );

        const stored = yield* eventually(
          "the subagent's conversation to take the Supervised mode",
          conversationPermissions(brain, child),
          (permissions) => permissions.mode === supervised.mode
        );
        const asked = yield* send(child, "Touch ran.txt.");
        const detail = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the command to ask or to run",
            api.ThreadDetailView.get(child),
            (found) => Option.isSome(pendingGateOf(found)) || existsSync(ran)
          )
        );
        const pending = pendingGateOf(detail);
        const ranUnasked = existsSync(ran);

        yield* brain.stop;

        expect({
          started: started.status,
          asked: asked.status,
          stored,
          toolName: pending,
          ranUnasked,
        }).toStrictEqual({
          started: 202,
          asked: 202,
          stored: supervised,
          toolName: Option.some(BASH),
          ranUnasked: false,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "asks again for a command allowed for the thread or always while the subagent was read only, once it is widened",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-read-only-answer-");
        const root = path.join(dir, "project");
        const ran = path.join(root, "ran.txt");
        const projectId = ProjectId.make("p-e2e-read-only-answer");
        const threadId = ThreadId.make("t-e2e-read-only-answer");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Answer phone");
        const send = (to: ThreadId, text: string) =>
          postJson(
            `${brain.server.baseUrl}/api/threads/${to}/messages`,
            { text },
            bearer(device.token)
          );

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId,
              title: Title.make("Read-only answer"),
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
        yield* answerEach(brain, (asked) => {
          if (!asked.offers(REPORT_TOOL)) {
            return Option.contains(asked.lastUserText, "Start a helper.")
              ? toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    { title: "Helper", task: "Wait for the user." },
                  ],
                ])
              : textTurn("Noted.");
          }

          if (asked.answers(BASH)) {
            return textTurn("Done with the file.");
          }

          return Option.contains(asked.lastUserText, "Touch ran.txt.")
            ? toolTurn([[BASH, { command: "touch ran.txt" }]])
            : textTurn("Waiting.");
        });

        yield* send(threadId, "Start a helper.");

        const child = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the project thread to start a subagent",
            api.ThreadDetailView.get(threadId).pipe(Effect.map(firstChildOf)),
            Option.isSome
          )
        ).pipe(Effect.map(Option.getOrThrow));
        const setMode = (permissions: Permissions) =>
          Effect.gen(function* () {
            yield* withApi(brain, device.token, (api) =>
              api.SetPermissions({ threadId: child, permissions })
            );
            yield* eventually(
              `the subagent's conversation to take ${permissions.mode}`,
              conversationPermissions(brain, child),
              (stored) => stored.mode === permissions.mode
            );
          });
        const parkCommand = (answered: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            yield* send(child, "Touch ran.txt.");

            const detail = yield* withApi(brain, device.token, (api) =>
              eventually(
                "the command to ask or to run",
                api.ThreadDetailView.get(child),
                (found) =>
                  Option.exists(
                    pendingGateIdOf(found),
                    (approvalId) => !answered.includes(approvalId)
                  ) || existsSync(ran)
              )
            );

            return pendingGateIdOf(detail);
          });
        const answerWhileReadOnly = (
          approvalId: Option.Option<string>,
          decision: "accept_for_thread" | "accept_always"
        ) =>
          Effect.gen(function* () {
            yield* setMode(readOnly);
            yield* withApi(brain, device.token, (api) =>
              api.AnswerToolApproval(
                {
                  approvalId: ApprovalId.make(Option.getOrThrow(approvalId)),
                  threadId: child,
                  decision,
                  note: Option.none(),
                  decider: Option.none(),
                },
                { consistency: "strong" }
              )
            );
            yield* harnessIdle(brain, child);
            yield* setMode(supervised);
          });

        yield* harnessIdle(brain, child);
        yield* setMode(supervised);

        const first = yield* parkCommand([]);

        yield* answerWhileReadOnly(first, "accept_for_thread");

        const second = yield* parkCommand(Option.toArray(first));

        yield* answerWhileReadOnly(second, "accept_always");

        const third = yield* parkCommand([
          ...Option.toArray(first),
          ...Option.toArray(second),
        ]);
        const stored = yield* conversationPermissions(brain, child);
        const standing = yield* withApi(brain, device.token, (api) =>
          api.SettingsView.get(BRAIN_KEY)
        );

        yield* brain.stop;

        expect({
          asked: [first, second, third].map(Option.isSome),
          stored,
          standing: standing?.settings.alwaysAllowedTools,
          ran: existsSync(ran),
        }).toStrictEqual({
          asked: [true, true, true],
          stored: supervised,
          standing: [],
          ran: false,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
