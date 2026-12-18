import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import type { RunState } from "@cairn/domain/aggregates/Thread";
import {
  InvalidWorkflowTransition,
  StopWorkflow,
} from "@cairn/domain/aggregates/Workflow";
import type { WorkflowRecord } from "@cairn/domain/aggregates/Workflow";
import {
  ApprovalId,
  BrainId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  WorkflowId,
} from "@cairn/domain/Ids";
import { ModelSpec, ScriptHash } from "@cairn/domain/Types";
import {
  ShellSidebar,
  shellSidebarOf,
} from "@cairn/domain/views/ShellSidebarView";
import { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import {
  runFactsOf,
  WorkflowRuns,
  workflowRunsOf,
} from "@cairn/domain/views/WorkflowRunsView";
import {
  workflowStep,
  WorkflowSteps,
} from "@cairn/domain/views/WorkflowStepsView";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  ConfigProvider,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Schema,
  Stdio,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient, HttpClientResponse } from "effect/http";
import { Rpc } from "effect/rpc";

import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, run } from "../src/Cli.ts";
import { CliOutput } from "../src/CliOutput.ts";
import { CREDENTIALS_FILE, HOSTS_FILE } from "../src/HostsStore.ts";
import { tempDir, testLimit, textOf } from "./TestKit.ts";
import type { Captured, Invocation } from "./TestKit.ts";

const QUICK_LIMIT = testLimit(15_000);

const HOST = "attic.example.test";

const TOKEN = "attic-device-token";

const AT = DateTime.makeUnsafe("2026-12-01T10:00:00Z");

const PROJECT = ProjectId.make("project-garden");

const PROJECT_THREAD = ThreadId.make("thread-garden");

const SIDE_THREAD = ThreadId.make("thread-shed");

const WORKFLOW = WorkflowId.make("workflow-prune");

const SONNET = ModelSpec.make("anthropic/claude-sonnet");

const idleRun: RunState = {
  activity: "idle",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
};

const SIDEBAR = shellSidebarOf({
  projects: [
    {
      projectId: PROJECT,
      title: "Garden",
      root: "/home/someone/garden",
      isScratch: false,
      projectThreadId: Option.some(PROJECT_THREAD),
      earlierThreadIds: [],
    },
  ],
  threads: [
    {
      threadId: PROJECT_THREAD,
      projectId: PROJECT,
      lineage: Option.none(),
      title: Option.some("Garden planner"),
      model: Option.some(SONNET),
      run: idleRun,
      requestedAt: AT,
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
    {
      threadId: SIDE_THREAD,
      projectId: PROJECT,
      lineage: Option.none(),
      title: Option.some("Shed repairs"),
      model: Option.none(),
      run: { ...idleRun, activity: "working" },
      requestedAt: AT,
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
  ],
  requests: [
    {
      approvalId: ApprovalId.make("approval-water"),
      threadId: PROJECT_THREAD,
      rootThreadId: PROJECT_THREAD,
      kind: "question",
    },
  ],
  goals: [],
  visits: [],
});

const gateOf = (
  id: string,
  status: RequestedApproval["status"]
): ThreadDetail["approvals"][number] => ({
  approvalId: ApprovalId.make(id),
  approval: {
    _tag: "Requested",
    threadId: PROJECT_THREAD,
    parentThreadId: Option.none(),
    rootThreadId: PROJECT_THREAD,
    origin: Option.none(),
    route: "user",
    kind: "tool_gate",
    payload: { _tag: "tool_gate", toolName: "bash", summary: "Dig the bed" },
    status,
    answer: Option.none(),
    decider: Option.none(),
    escalation: Option.none(),
    cancelReason: Option.none(),
    requestedAt: AT,
    settledAt: status === "pending" ? Option.none() : Option.some(AT),
  },
});

const DETAIL: ThreadDetail = {
  thread: {
    _tag: "Thread",
    projectId: PROJECT,
    lineage: Option.none(),
    title: Option.some("Garden planner"),
    titleSource: Option.some("user"),
    model: Option.some(SONNET),
    workspace: {
      _tag: "ProjectCheckout",
      branch: Option.none(),
      path: Option.none(),
    },
    origin: Option.none(),
    modeCeiling: "full-access",
    permissions: { mode: "approval-required", allow: [] },
    budget: {
      maxListMicros: Option.none(),
      maxTokens: Option.none(),
      warnPercent: 80,
    },
    spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    run: idleRun,
    launched: true,
    stopRequested: false,
    wakeHeld: false,
    archived: false,
    deleted: false,
    requestedAt: AT,
    doneWhen: Option.none(),
    autoWakes: Option.none(),
    stop: Option.none(),
    forkFrom: Option.none(),
    heldByPlanMode: Option.none(),
    limitResume: Option.none(),
    toolSwitches: { disabledSkills: [] },
  },
  approvals: [
    gateOf("approval-dug", "answered"),
    gateOf("approval-raked", "cancelled"),
    gateOf("approval-dig", "pending"),
  ],
  children: [],
  descendantRequests: [],
};

const workflowRecord = (status: WorkflowRecord["status"]): WorkflowRecord => ({
  _tag: "Workflow",
  threadId: PROJECT_THREAD,
  origin: Option.none(),
  launchRunId: RunId.make("run-launch"),
  approvalId: ApprovalId.make("approval-launch"),
  name: "Prune the beds",
  description: "Trim every bed",
  args: Option.none(),
  envelope: {
    scriptHash: ScriptHash.make("sha-1"),
    models: [{ spec: SONNET, write: true }],
    modes: ["auto"],
    maxNodes: 3,
    budget: {
      maxListMicros: Option.none(),
      maxTokens: Option.none(),
      warnPercent: 80,
    },
  },
  callSites: [],
  status,
  runOnOne: false,
  budget: {
    maxListMicros: Option.none(),
    maxTokens: Option.none(),
    warnPercent: 80,
  },
  phases: ["Trim"],
  nodes: [
    {
      nodeId: NodeId.make("node-north"),
      phase: Option.some("Trim"),
      label: "North bed",
      model: SONNET,
      write: true,
      mode: "auto",
      briefId: Option.none(),
      status: "running",
      childThreadId: Option.some(ThreadId.make("thread-north")),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
  ],
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  softLineCrossed: false,
  hardLineCrossed: false,
  decider: Option.none(),
  declineReason: Option.none(),
  proposedAt: AT,
  startedAt: Option.some(AT),
  endedAt: Option.none(),
});

const runsWith = (status: WorkflowRecord["status"]) =>
  workflowRunsOf([runFactsOf(WORKFLOW, workflowRecord(status))], []);

const HISTORY = {
  entriesOffset: 0,
  activeEntries: 4,
  items: [
    {
      offset: 0,
      entryId: 1,
      kind: "cairn.user",
      role: "user",
      from: null,
      content: "Plan the spring beds",
      data: {},
      truncated: false,
    },
    {
      offset: 1,
      entryId: 2,
      kind: "pi.assistant",
      role: "assistant",
      from: null,
      content: [{ type: "toolCall", name: "read" }],
      data: {},
      truncated: false,
    },
    {
      offset: 2,
      entryId: 3,
      kind: "pi.tool-result",
      role: "tool_result",
      from: null,
      content: [{ type: "text", text: "beds.md" }],
      data: {},
      truncated: false,
    },
    {
      offset: 3,
      entryId: 4,
      kind: "pi.assistant",
      role: "assistant",
      from: null,
      content: [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: "Tomatoes go north." },
      ],
      data: {},
      truncated: false,
    },
  ],
};

interface SeenRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: Option.Option<string>;
  readonly body: Option.Option<string>;
}

interface RpcCall {
  readonly tag: string;
  readonly payload: unknown;
}

const RequestLine = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Finite]),
    tag: Schema.String,
    payload: Schema.Unknown,
  })
);

const decodeRequestLine = Schema.decodeUnknownOption(RequestLine);

const PayloadKey = Schema.Struct({ key: Schema.String });

const StopPayload = Schema.Struct({
  input: Schema.Struct({ workflowId: Schema.String }),
});

const payloadsOf = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  brain: FakeBrain,
  tag: string,
  schema: S
) =>
  brain.calls
    .filter((call) => call.tag === tag)
    .flatMap((call) =>
      Option.toArray(Schema.decodeUnknownOption(schema)(call.payload))
    );

const viewReply = <S extends Schema.Top & { readonly EncodingServices: never }>(
  state: S,
  value: S["Type"] | null
): unknown =>
  Schema.encodeSync(
    Schema.toCodecJson(
      Schema.Exit(Schema.NullOr(state), Schema.Never, Schema.Defect())
    )
  )(Exit.succeed(value));

const encodeStopExit = Schema.encodeSync(
  Schema.toCodecJson(Rpc.exitSchema(StopWorkflow.rpc))
);

const MISSING_REPLY = viewReply(Schema.Never, null);

const RECEIPT = {
  reply: undefined,
  stream: `Workflow/${WORKFLOW}`,
  version: 3,
  commits: [{ stream: `Workflow/${WORKFLOW}`, version: 3 }],
};

interface FakeBrain {
  readonly seen: Array<SeenRequest>;
  readonly calls: Array<RpcCall>;
  readonly replies: Map<string, Array<unknown>>;
  readonly routes: Map<string, unknown>;
}

const fakeBrain = (): FakeBrain => ({
  seen: [],
  calls: [],
  replies: new Map(),
  routes: new Map(),
});

const jsonResponse = (status: number, body: unknown) =>
  Response.json(body, { status });

const nextReply = (brain: FakeBrain, tag: string): unknown => {
  const queued = brain.replies.get(tag) ?? [];
  const [first, ...rest] = queued;

  if (rest.length > 0) {
    brain.replies.set(tag, rest);
  }

  return first ?? MISSING_REPLY;
};

const domainAnswer = (brain: FakeBrain, body: string): Response => {
  const lines = body
    .split("\n")
    .flatMap((line) => Option.toArray(decodeRequestLine(line)));
  const answers = lines.map((line) => {
    brain.calls.push({ tag: line.tag, payload: line.payload });

    return JSON.stringify({
      _tag: "Exit",
      requestId: line.id,
      exit: nextReply(brain, line.tag),
    });
  });

  return new Response(answers.map((answer) => `${answer}\n`).join(""), {
    headers: { "content-type": "application/x-ndjson" },
  });
};

const answerOf = (brain: FakeBrain, seen: SeenRequest): Response => {
  if (
    !Option.exists(seen.authorization, (value) => value === `Bearer ${TOKEN}`)
  ) {
    return jsonResponse(401, {
      code: "unauthenticated",
      message: "Send a bearer token.",
    });
  }

  if (seen.method === "GET" && seen.path === "/api/auth/whoami") {
    return jsonResponse(200, { brainId: "brain-attic", name: "Attic" });
  }

  if (seen.method === "POST" && seen.path === "/api/domain/") {
    return domainAnswer(
      brain,
      Option.getOrElse(seen.body, () => "")
    );
  }

  const routed = brain.routes.get(`${seen.method} ${seen.path}`);

  return routed === undefined
    ? jsonResponse(404, { code: "not_found" })
    : jsonResponse(seen.method === "POST" ? 202 : 200, routed);
};

const fakeClient = (brain: FakeBrain) =>
  HttpClient.make((request, url) => {
    const seen: SeenRequest = {
      method: request.method,
      path: `${url.pathname}${url.search}`,
      authorization: Option.fromUndefinedOr(request.headers.authorization),
      body:
        request.body._tag === "Uint8Array"
          ? Option.some(new TextDecoder().decode(request.body.body))
          : Option.none(),
    };

    brain.seen.push(seen);

    return Effect.succeed(
      HttpClientResponse.fromWeb(request, answerOf(brain, seen))
    );
  });

const writeConfig = (configDir: string, token: string) => {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    path.join(configDir, HOSTS_FILE),
    JSON.stringify({
      hosts: [
        {
          name: "attic",
          brainId: BrainId.make("brain-attic"),
          url: `http://${HOST}`,
          deviceId: null,
          default: true,
        },
      ],
    })
  );
  writeFileSync(
    path.join(configDir, CREDENTIALS_FILE),
    JSON.stringify({ tokens: { "brain-attic": token } })
  );
};

const cliAgainst = (
  brain: FakeBrain,
  argv: ReadonlyArray<string>,
  stdin = ""
) =>
  Effect.gen(function* () {
    const lines = yield* Ref.make<Captured>({ out: [], err: [] });
    const output = Layer.succeed(
      CliOutput,
      CliOutput.of({
        out: (line) =>
          Ref.update(lines, (current) => ({
            out: [...current.out, line],
            err: current.err,
          })),
        err: (line) =>
          Ref.update(lines, (current) => ({
            out: current.out,
            err: [...current.err, line],
          })),
      })
    );
    const code = yield* run(argv).pipe(
      Effect.provide(
        Layer.mergeAll(
          output,
          NodeServices.layer,
          Layer.succeed(HttpClient.HttpClient, fakeClient(brain)),
          SecureRandom.layerWebCrypto,
          ConfigProvider.layer(ConfigProvider.fromUnknown({})),
          Stdio.layerTest({
            stdin: Stream.make(new TextEncoder().encode(stdin)),
          })
        )
      )
    );
    const captured = yield* Ref.get(lines);

    return { code, ...captured, text: textOf(captured) } satisfies Invocation;
  });

const configured = (token: string = TOKEN) =>
  Effect.gen(function* () {
    const dir = yield* tempDir("cairn-cli-thread-");
    const configDir = path.join(dir, "config");

    writeConfig(configDir, token);

    return configDir;
  });

const ListedJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      project: Schema.String,
      place: Schema.String,
      thread: Schema.Struct({
        threadId: Schema.String,
        pendingRequests: Schema.Finite,
      }),
    })
  )
);

describe("cairn thread", () => {
  it.effect(
    "lists the brain's threads with the device's token, as lines or as JSON",
    () =>
      Effect.gen(function* () {
        const configDir = yield* configured();
        const brain = fakeBrain();

        brain.replies.set("ShellSidebarView.get", [
          viewReply(ShellSidebar, SIDEBAR),
        ]);

        const listed = yield* cliAgainst(brain, [
          "thread",
          "list",
          "--config-dir",
          configDir,
        ]);
        const asJson = yield* cliAgainst(brain, [
          "thread",
          "--json",
          "--config-dir",
          configDir,
        ]);
        const decoded = yield* Schema.decodeEffect(ListedJson)(
          asJson.out.join("\n")
        );

        expect({
          code: listed.code,
          out: listed.out,
          jsonCode: asJson.code,
          json: decoded,
          tokens: brain.seen.map((seen) => seen.authorization),
        }).toStrictEqual({
          code: EXIT_OK,
          out: [
            "thread-garden  needs you  Garden / Garden planner",
            "thread-shed  working    Garden / Shed repairs",
          ],
          jsonCode: EXIT_OK,
          json: [
            {
              project: "Garden",
              place: "project",
              thread: { threadId: "thread-garden", pendingRequests: 1 },
            },
            {
              project: "Garden",
              place: "top_level",
              thread: { threadId: "thread-shed", pendingRequests: 0 },
            },
          ],
          tokens: brain.seen.map(() => Option.some(`Bearer ${TOKEN}`)),
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );

  it.effect(
    "shows a thread's state and its latest messages, skipping tool turns",
    () =>
      Effect.gen(function* () {
        const configDir = yield* configured();
        const brain = fakeBrain();

        brain.replies.set("ThreadDetailView.get", [
          viewReply(ThreadDetail, DETAIL),
        ]);
        brain.routes.set("GET /api/threads/thread-garden/history", HISTORY);

        const shown = yield* cliAgainst(brain, [
          "thread",
          "show",
          "thread-garden",
          "--config-dir",
          configDir,
        ]);
        const latest = yield* cliAgainst(brain, [
          "thread",
          "show",
          "thread-garden",
          "--messages",
          "1",
          "--config-dir",
          configDir,
        ]);

        expect({
          code: shown.code,
          out: shown.out,
          latest: latest.out.slice(3),
        }).toStrictEqual({
          code: EXIT_OK,
          out: [
            "Garden planner",
            "thread-garden  idle  anthropic/claude-sonnet",
            "waiting for 1 answer(s)",
            "\n[user]\nPlan the spring beds",
            "\n[assistant]\nTomatoes go north.",
          ],
          latest: ["\n[assistant]\nTomatoes go north."],
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );

  it.effect(
    "sends a message read from standard input when the message is -",
    () =>
      Effect.gen(function* () {
        const configDir = yield* configured();
        const brain = fakeBrain();

        brain.routes.set("POST /api/threads/thread-shed/messages", {
          accepted: true,
          requestId: "msg-1",
        });

        const piped = yield* cliAgainst(
          brain,
          ["thread", "send", "thread-shed", "-", "--config-dir", configDir],
          "Fix the hinge\nthen oil it\n"
        );
        const typed = yield* cliAgainst(brain, [
          "thread",
          "send",
          "thread-shed",
          "Paint",
          "the",
          "door",
          "--config-dir",
          configDir,
        ]);
        const empty = yield* cliAgainst(
          brain,
          ["thread", "send", "thread-shed", "-", "--config-dir", configDir],
          "  \n"
        );
        const bodies = brain.seen
          .filter((seen) => seen.method === "POST")
          .map((seen) => Option.getOrElse(seen.body, () => ""));

        expect({
          piped: piped.code,
          pipedOut: piped.out,
          typed: typed.code,
          empty: empty.code,
          bodies,
        }).toStrictEqual({
          piped: EXIT_OK,
          pipedOut: ["sent to thread-shed as request msg-1"],
          typed: EXIT_OK,
          empty: EXIT_USAGE,
          bodies: [
            JSON.stringify({ text: "Fix the hinge\nthen oil it\n" }),
            JSON.stringify({ text: "Paint the door" }),
          ],
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );

  it.effect(
    "exits with the failure code when the brain refuses the device's token",
    () =>
      Effect.gen(function* () {
        const configDir = yield* configured("revoked-token");
        const brain = fakeBrain();
        const refused = yield* cliAgainst(brain, [
          "thread",
          "list",
          "--config-dir",
          configDir,
        ]);
        const anonymous = yield* cliAgainst(brain, [
          "workflow",
          "list",
          "--url",
          `http://${HOST}`,
          "--config-dir",
          configDir,
        ]);

        expect({
          code: refused.code,
          message: refused.err[0] ?? "",
          anonymous: anonymous.code,
          domainCalls: brain.calls.length,
        }).toStrictEqual({
          code: EXIT_FAILED,
          message:
            "cairn: The brain answered 401 while listing threads (unauthenticated): Send a bearer token.",
          anonymous: EXIT_FAILED,
          domainCalls: 0,
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );
});

describe("cairn workflow", () => {
  it.effect(
    "lists and shows workflow runs with their phases and nodes",
    () =>
      Effect.gen(function* () {
        const configDir = yield* configured();
        const brain = fakeBrain();

        brain.replies.set("WorkflowRunsView.get", [
          viewReply(WorkflowRuns, runsWith("running")),
        ]);
        brain.replies.set("WorkflowStepsView.get", [
          viewReply(WorkflowSteps, {
            workflows: [workflowStep(WORKFLOW, workflowRecord("running"))],
          }),
        ]);

        const listed = yield* cliAgainst(brain, [
          "workflow",
          "list",
          "--config-dir",
          configDir,
        ]);
        const shown = yield* cliAgainst(brain, [
          "workflow",
          "show",
          WORKFLOW,
          "--config-dir",
          configDir,
        ]);
        const missing = yield* cliAgainst(brain, [
          "workflow",
          "show",
          "workflow-absent",
          "--config-dir",
          configDir,
        ]);

        expect({
          listed: listed.out,
          shown: shown.out,
          missing: missing.code,
          stepsKeys: payloadsOf(brain, "WorkflowStepsView.get", PayloadKey),
        }).toStrictEqual({
          listed: [
            "workflow-prune  running   0/1 nodes  Prune the beds  thread thread-garden",
          ],
          shown: [
            "workflow-prune  running   0/1 nodes  Prune the beds  thread thread-garden",
            "  phase running  Trim  (1 nodes)",
            "  node  running  node-north  North bed  anthropic/claude-sonnet  thread thread-north",
          ],
          missing: EXIT_FAILED,
          stepsKeys: [{ key: PROJECT_THREAD }],
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );

  it.effect(
    "stops a running workflow by sending StopWorkflow and leaves an ended one alone",
    () =>
      Effect.gen(function* () {
        const configDir = yield* configured();
        const brain = fakeBrain();

        brain.replies.set("WorkflowRunsView.get", [
          viewReply(WorkflowRuns, runsWith("running")),
          viewReply(WorkflowRuns, runsWith("stopped")),
        ]);
        brain.replies.set("StopWorkflow", [
          encodeStopExit(Exit.succeed(RECEIPT)),
        ]);

        const stopped = yield* cliAgainst(brain, [
          "workflow",
          "stop",
          WORKFLOW,
          "--config-dir",
          configDir,
        ]);
        const stopPayloads = payloadsOf(brain, "StopWorkflow", StopPayload);
        const again = yield* cliAgainst(brain, [
          "workflow",
          "stop",
          WORKFLOW,
          "--json",
          "--config-dir",
          configDir,
        ]);

        expect({
          code: stopped.code,
          out: stopped.out,
          stopPayloads,
          againCode: again.code,
          againErr: again.err,
          againOutcome: again.out.join("\n").includes('"already_ended"'),
          stopsSent: brain.calls.filter((call) => call.tag === "StopWorkflow")
            .length,
        }).toStrictEqual({
          code: EXIT_OK,
          out: [
            "workflow-prune  stopped   0/1 nodes  Prune the beds  thread thread-garden",
          ],
          stopPayloads: [{ input: { workflowId: WORKFLOW } }],
          againCode: EXIT_OK,
          againErr: [
            "workflow run workflow-prune has already ended; nothing to stop.",
          ],
          againOutcome: true,
          stopsSent: 1,
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );

  it.effect(
    "reports a stop the brain refuses as already ended",
    () =>
      Effect.gen(function* () {
        const configDir = yield* configured();
        const brain = fakeBrain();

        brain.replies.set("WorkflowRunsView.get", [
          viewReply(WorkflowRuns, workflowRunsOf([], [])),
        ]);
        brain.replies.set("StopWorkflow", [
          encodeStopExit(
            Exit.fail(
              new InvalidWorkflowTransition({
                workflowId: WORKFLOW,
                status: "finished",
                transition: "stop",
              })
            )
          ),
        ]);

        const refused = yield* cliAgainst(brain, [
          "workflow",
          "stop",
          WORKFLOW,
          "--config-dir",
          configDir,
        ]);

        expect({
          code: refused.code,
          err: refused.err,
          out: refused.out,
        }).toStrictEqual({
          code: EXIT_OK,
          err: [
            "workflow run workflow-prune has already ended; nothing to stop.",
          ],
          out: ["workflow-prune  already ended"],
        });
      }).pipe(Effect.scoped),
    QUICK_LIMIT
  );
});
