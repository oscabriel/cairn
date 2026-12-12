import { mkdirSync } from "node:fs";
import path from "node:path";

import { Approval } from "@cairn/domain/aggregates/Approval";
import { ApprovalId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { ASK_USER_TOOL } from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import {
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

const ASK_USER_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 50;

const QUESTION = "Which branch should the release go out from?";

const OPTIONS = [
  "main",
  "release",
  "hotfix",
  "staging",
  "next",
  "beta",
  "lts",
  "canary",
  "Hold the release",
];

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const ids = {
  projectId: ProjectId.make("p-e2e-ask-user"),
  threadId: ThreadId.make("t-e2e-ask-user"),
};

const staged = (dataDir: string) =>
  Effect.acquireRelease(bootBrain({ dataDir }), (brain) => brain.stop);

const openProject = (brain: Brain, token: string, root: string) =>
  withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: ids.projectId,
        title: Title.make("Release"),
        root,
        isScratch: false,
      });
      yield* api.LaunchProjectThread(
        {
          threadId: ids.threadId,
          projectId: ids.projectId,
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

const ask = (brain: Brain, token: string, text: string) =>
  postJson(
    `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
    { text },
    bearer(token)
  ).pipe(
    Effect.flatMap((reply) =>
      reply.status === 202
        ? Effect.void
        : Effect.die(
            new MessageRefused({
              threadId: ids.threadId,
              status: reply.status,
            })
          )
    )
  );

interface ToolAnswer {
  readonly text: string;
  readonly isError: boolean;
}

const answersOf = (
  messages: ReadonlyArray<Message>
): ReadonlyArray<ToolAnswer> =>
  messages.flatMap((message) =>
    message.role === "toolResult" && message.toolName === ASK_USER_TOOL
      ? [
          {
            text: message.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n"),
            isError: message.isError,
          },
        ]
      : []
  );

const scripted = (requests: Array<ReadonlyArray<Message>>) =>
  Array.from({ length: SCRIPT_STEPS }, (): FauxResponseStep => (context) => {
    requests.push([...context.messages]);

    return answersOf(context.messages).length > 0
      ? textTurn("Releasing as you said.")
      : toolTurn([[ASK_USER_TOOL, { question: QUESTION, options: OPTIONS }]]);
  });

const pendingQuestion = (detail: ThreadDetail | null) =>
  Option.fromUndefinedOr(
    detail?.approvals.find(
      ({ approval }) =>
        approval.kind === "question" && approval.status === "pending"
    )
  );

const storedApproval = (brain: Brain, approvalId: ApprovalId) =>
  brain.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;
      const state = yield* approvals.get(approvalId);

      return state._tag === "Requested"
        ? Option.some({
            route: state.route,
            status: state.status,
            decider: state.decider,
          })
        : Option.none();
    })
  );

describe("ask_user end to end", () => {
  it.live(
    "puts a project thread's question to the user, and the user's answer reaches its next model request",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-ask-user-");
        const root = path.join(dir, "project");

        mkdirSync(root);

        const brain = yield* staged(path.join(dir, "brain"));
        const device = yield* pairDevice(brain, "Asked laptop");
        const requests: Array<ReadonlyArray<Message>> = [];

        yield* openProject(brain, device.token, root);
        Option.map(brain.faux, (handle) => {
          handle.setResponses(scripted(requests));
        });
        yield* ask(brain, device.token, "Cut the release.");

        const line = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the question to wait on the user in the thread's detail",
            api.ThreadDetailView.get(ids.threadId),
            (detail) => Option.isSome(pendingQuestion(detail))
          )
        ).pipe(Effect.map(pendingQuestion));
        const approvalId = Option.match(line, {
          onNone: () => ApprovalId.make("no-question"),
          onSome: (found) => found.approvalId,
        });
        const before = requests.length;

        yield* withApi(brain, device.token, (api) =>
          api.AnswerApproval({
            approvalId,
            answer: {
              _tag: "question",
              decision: "answer",
              text: "Ship from main.",
              reason: Option.none(),
              answers: Option.none(),
            },
            decider: Option.none(),
          })
        );

        const answered = yield* eventually(
          "the answer to reach the model",
          Effect.sync(() =>
            requests.flatMap((messages) => answersOf(messages))
          ),
          (found) => found.length > 0
        );

        expect({
          shown: Option.map(line, ({ approval }) => ({
            threadId: approval.threadId,
            parentThreadId: approval.parentThreadId,
            route: approval.route,
            payload: approval.payload,
          })),
          waitedWithoutAModelRequest: before,
          answered,
          stored: yield* storedApproval(brain, approvalId),
        }).toStrictEqual({
          shown: Option.some({
            threadId: ids.threadId,
            parentThreadId: Option.none(),
            route: "user",
            payload: {
              _tag: "question",
              question: QUESTION,
              options: OPTIONS,
              reasonFor: [],
              questions: Option.none(),
              blocking: true,
            },
          }),
          waitedWithoutAModelRequest: 1,
          answered: [
            { text: "The user answered: Ship from main.", isError: false },
          ],
          stored: Option.some({
            route: "user",
            status: "answered",
            decider: Option.some({
              _tag: "User",
              deviceId: Option.some(device.deviceId),
            }),
          }),
        });
      }).pipe(Effect.scoped),
    ASK_USER_LIMIT
  );
});
