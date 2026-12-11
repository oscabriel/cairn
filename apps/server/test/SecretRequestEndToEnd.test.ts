import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { Approval } from "@cairn/domain/aggregates/Approval";
import { ApprovalId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { REQUEST_SECRET_TOOL } from "@cairn/harness/tools/SecretTools";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Logger, Option, References, Schema } from "effect";

import { SecretSweepInterval } from "../src/rim/SecretFilesLive.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  send,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const SECRET_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 50;

const SECRET = "ghp_cairnE2eSecretValue7f3a9c1e5b";

const LABEL = "GitHub token";

const REASON = "To open the pull request for the release branch.";

const OWNER_ONLY = 0o600;

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const ids = {
  projectId: ProjectId.make("p-e2e-secret"),
  threadId: ThreadId.make("t-e2e-secret"),
};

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
            new MessageRefused({ threadId: ids.threadId, status: reply.status })
          )
    )
  );

interface SeenFile {
  readonly path: string;
  readonly content: string;
  readonly mode: number;
  readonly foundBySearch: ReadonlyArray<string>;
}

interface ToolAnswer {
  readonly text: string;
  readonly isError: boolean;
}

const answersOf = (
  messages: ReadonlyArray<Message>
): ReadonlyArray<ToolAnswer> =>
  messages.flatMap((message) =>
    message.role === "toolResult" && message.toolName === REQUEST_SECRET_TOOL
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

const filesUnder = (folder: string): ReadonlyArray<string> =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);

    return entry.isDirectory() ? filesUnder(full) : [full];
  });

const holdingSecret = (folder: string): ReadonlyArray<string> =>
  filesUnder(folder).filter((file) =>
    readFileSync(file).includes(Buffer.from(SECRET, "utf-8"))
  );

const PATH_IN_ANSWER = /It is in (?<path>\/\S+), which holds/u;

const fileNamedIn = (
  answer: ToolAnswer,
  dataDir: string
): Option.Option<SeenFile> =>
  Option.map(
    Option.fromNullishOr(PATH_IN_ANSWER.exec(answer.text)?.groups?.path),
    (named) => ({
      path: named,
      content: readFileSync(named, "utf-8"),
      mode: statSync(named).mode % 0o1000,
      foundBySearch: holdingSecret(dataDir),
    })
  );

const scripted = (
  requests: Array<ReadonlyArray<Message>>,
  seen: Array<SeenFile>,
  dataDir: string
) =>
  Array.from({ length: SCRIPT_STEPS }, (): FauxResponseStep => (context) => {
    requests.push([...context.messages]);

    const answers = answersOf(context.messages);

    if (answers.length === 0) {
      return toolTurn([
        [REQUEST_SECRET_TOOL, { label: LABEL, reason: REASON }],
      ]);
    }

    seen.push(
      ...answers.flatMap((answer) =>
        Option.toArray(fileNamedIn(answer, dataDir))
      )
    );

    return textTurn("Opened the pull request.");
  });

const pendingSecret = (detail: ThreadDetail | null) =>
  Option.fromUndefinedOr(
    detail?.approvals.find(
      ({ approval }) =>
        approval.kind === "secret_request" && approval.status === "pending"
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
            answer: state.answer,
            decider: state.decider,
          })
        : Option.none();
    })
  );

const LogLine = Schema.fromJsonString(
  Schema.Struct({
    annotations: Schema.Record(Schema.String, Schema.Unknown),
  })
);

const decodeLogLine = Schema.decodeUnknownOption(LogLine);

const linesOf = (
  logs: ReadonlyArray<string>,
  event: string
): ReadonlyArray<ReadonlyArray<unknown>> =>
  logs.flatMap((line) =>
    Option.toArray(decodeLogLine(line)).flatMap(({ annotations }) =>
      annotations.event === event
        ? [[annotations.why, annotations.approvalId, annotations.threadId]]
        : []
    )
  );

const secretPost = (
  brain: Brain,
  approvalId: ApprovalId,
  body: unknown,
  headers: Record<string, string>,
  threadId: ThreadId = ids.threadId
) =>
  postJson(
    `${brain.server.baseUrl}/api/threads/${threadId}/secrets/${approvalId}`,
    body,
    headers
  );

describe("request_secret end to end", () => {
  it.live(
    "hands the agent a path to an owner-only file holding the user's secret, which no store, log, transcript or model request ever holds",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-secret-");
        const root = path.join(dir, "project");
        const dataDir = path.join(dir, "brain");
        const logs: Array<string> = [];

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir }).pipe(
          Effect.provideService(SecretSweepInterval, Duration.millis(100)),
          Effect.provideService(
            Logger.CurrentLoggers,
            new Set([
              Logger.map(Logger.formatJson, (line) => {
                logs.push(line);
              }),
            ])
          ),
          Effect.provideService(References.MinimumLogLevel, "All")
        );

        yield* Effect.addFinalizer(() => brain.stop);

        const device = yield* pairDevice(brain, "Secret laptop");
        const requests: Array<ReadonlyArray<Message>> = [];
        const seen: Array<SeenFile> = [];

        yield* openProject(brain, device.token, root);
        Option.map(brain.faux, (handle) => {
          handle.setResponses(scripted(requests, seen, dataDir));
        });
        yield* ask(brain, device.token, "Open the release pull request.");

        const line = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the secret request to wait on the user",
            api.ThreadDetailView.get(ids.threadId),
            (detail) => Option.isSome(pendingSecret(detail))
          )
        ).pipe(Effect.map(pendingSecret));
        const approvalId = Option.match(line, {
          onNone: () => ApprovalId.make("no-secret-request"),
          onSome: (found) => found.approvalId,
        });

        const refusals = {
          unauthenticated: (yield* secretPost(
            brain,
            approvalId,
            { value: SECRET },
            {}
          )).status,
          empty: (yield* secretPost(
            brain,
            approvalId,
            { value: "   " },
            bearer(device.token)
          )).status,
          otherThread: (yield* secretPost(
            brain,
            approvalId,
            { value: SECRET },
            bearer(device.token),
            ThreadId.make("t-e2e-elsewhere")
          )).status,
          declinedByDomainAsProvided: yield* withApi(
            brain,
            device.token,
            (api) =>
              api
                .AnswerApproval({
                  approvalId,
                  answer: { _tag: "secret_request", decision: "provided" },
                  decider: Option.none(),
                })
                .pipe(
                  Effect.as<string>("accepted"),
                  Effect.catchTag("InvalidDecision", (rejection) =>
                    Effect.succeed<string>(rejection.reason)
                  )
                )
          ),
        };

        const given = yield* secretPost(
          brain,
          approvalId,
          { value: ` ${SECRET}\n` },
          bearer(device.token)
        );
        const again = yield* secretPost(
          brain,
          approvalId,
          { value: "another value" },
          bearer(device.token)
        );

        const delivered = yield* eventually(
          "the secret's file path to reach the model",
          Effect.sync(() => [...seen]),
          (files) => files.length > 0
        );
        const expectedPath = path.join(dataDir, "secrets", approvalId);

        yield* eventually(
          "the file to go once the run ended",
          Effect.sync(() =>
            filesUnder(dataDir).filter((file) => file === expectedPath)
          ),
          (left) => left.length === 0
        );

        const history = yield* send(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/history`,
          { headers: bearer(device.token) }
        );
        const detail = yield* withApi(brain, device.token, (api) =>
          api.ThreadDetailView.get(ids.threadId)
        );
        const answers = requests.flatMap((messages) => answersOf(messages));

        expect({
          shown: Option.map(line, ({ approval }) => ({
            route: approval.route,
            payload: approval.payload,
          })),
          refusals,
          given: given.status,
          again: again.status,
          delivered,
          answeredWithPath: answers.map(
            (answer) => answer.text.includes(expectedPath) && !answer.isError
          ),
          stored: yield* storedApproval(brain, approvalId),
          storesHoldingIt: holdingSecret(dataDir),
          logsHoldingIt: logs.filter((text) => text.includes(SECRET)).length,
          lifecycleLines: [
            "secret given",
            "secret delivered to a file",
            "secret file removed",
          ].map((said) => logs.some((text) => text.includes(said))),
          refusalLines: linesOf(logs, "secret.refused"),
          removalLines: linesOf(logs, "secret.file_removed"),
          modelRequestsHoldingIt: JSON.stringify(requests).includes(SECRET),
          historyHoldsIt: JSON.stringify(history.body).includes(SECRET),
          detailHoldsIt: JSON.stringify(detail).includes(SECRET),
          historyStatus: history.status,
        }).toStrictEqual({
          shown: Option.some({
            route: "user",
            payload: { _tag: "secret_request", label: LABEL, reason: REASON },
          }),
          refusals: {
            unauthenticated: 401,
            empty: 400,
            otherThread: 404,
            declinedByDomainAsProvided: "secret_through_brain",
          },
          given: 200,
          again: 409,
          delivered: [
            {
              path: expectedPath,
              content: SECRET,
              mode: OWNER_ONLY,
              foundBySearch: [expectedPath],
            },
          ],
          answeredWithPath: [true],
          stored: Option.some({
            route: "user",
            status: "answered",
            answer: Option.some({
              _tag: "secret_request",
              decision: "provided",
            }),
            decider: Option.some({
              _tag: "User",
              deviceId: Option.some(device.deviceId),
            }),
          }),
          storesHoldingIt: [],
          logsHoldingIt: 0,
          lifecycleLines: [true, true, true],
          refusalLines: [
            ["invalid_secret", approvalId, ids.threadId],
            ["already_answered", approvalId, ids.threadId],
          ],
          removalLines: [["run_ended", approvalId, ids.threadId]],
          modelRequestsHoldingIt: false,
          historyHoldsIt: false,
          detailHoldsIt: false,
          historyStatus: 200,
        });
      }).pipe(Effect.scoped),
    SECRET_LIMIT
  );
});
