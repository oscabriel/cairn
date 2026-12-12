import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Approval, RequestApproval } from "@cairn/domain/aggregates/Approval";
import { Project } from "@cairn/domain/aggregates/Project";
import { RequestLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import {
  BeginWorkflow,
  ProposeWorkflow,
  RecordSpend,
  ReserveNode,
  SettleNode,
  Workflow,
} from "@cairn/domain/aggregates/Workflow";
import type { WorkflowRecord } from "@cairn/domain/aggregates/Workflow";
import { asSystem } from "@cairn/domain/AsSystem";
import {
  ApprovalId,
  BrainId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  WorkflowId,
} from "@cairn/domain/Ids";
import {
  DisplayText,
  NO_LIMIT_BUDGET,
  ScriptHash,
  Title,
} from "@cairn/domain/Types";
import type {
  ApprovalPayload,
  Budget,
  SpendReceipt,
  Workspace,
} from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { WorkflowIndexView } from "@cairn/domain/views/WorkflowIndexView";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option } from "effect";
import { HttpServerRequest } from "effect/http";

import {
  ConfigError,
  EMPTY_PATCH,
  resolveBrainConfig,
} from "../src/config/BrainConfig.ts";
import type { BrainSettingsPatch } from "../src/config/BrainConfig.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  rawStatus,
  respond,
  send,
  textTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const HARDENING_LIMIT = testLimit(120_000);

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

const addProjectThread = (
  api: CairnClient,
  ids: { readonly projectId: ProjectId; readonly threadId: ThreadId },
  root: string
) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Hardening"),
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
          workspace: projectCheckout,
          modeCeiling: "full-access",
          permissions: { mode: "full-access", allow: [] },
          budget: NO_LIMIT_BUDGET,
        },
      },
      { consistency: "strong" }
    );
  });

const threadOf = (detail: ThreadDetail | null) =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const launchedThread = (brain: Brain, token: string, threadId: ThreadId) =>
  withApi(brain, token, (api) =>
    eventually(
      `${threadId} to launch`,
      api.ThreadDetailView.get(threadId),
      (detail) => Option.exists(threadOf(detail), (thread) => thread.launched)
    )
  );

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const requestApproval = (
  brain: Brain,
  approvalId: ApprovalId,
  threadId: ThreadId,
  payload: ApprovalPayload
) =>
  brain.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;

      yield* approvals.send(
        new RequestApproval({
          approvalId,
          threadId,
          parentThreadId: Option.none(),
          rootThreadId: threadId,
          origin: Option.none(),
          route: "user",
          payload,
        })
      );
    })
  );

const workflowRecord = (brain: Brain, workflowId: WorkflowId) =>
  brain.access.run(
    Effect.gen(function* () {
      const workflows = yield* WorkflowIndexView;
      const found = yield* workflows.get(Workflow.ref(workflowId));

      return Option.filter(
        found,
        (state): state is WorkflowRecord => state._tag === "Workflow"
      );
    })
  );

const sendToWorkflow = (
  brain: Brain,
  command: ReserveNode | RecordSpend | SettleNode | BeginWorkflow
) =>
  brain.access.run(
    Effect.gen(function* () {
      const workflows = yield* Workflow;

      return yield* workflows.send(command).pipe(Effect.asVoid, Effect.exit);
    })
  );

const unpriced = (tokens: number): SpendReceipt => ({
  model: Option.some(FAUX_MODEL),
  basis: "unpriced",
  tokens,
  listMicros: 0,
  unpricedTokens: tokens,
});

const configRefusal = (dir: string, patch: Partial<BrainSettingsPatch>) =>
  resolveBrainConfig(
    dir,
    { brainId: BrainId.make("brain-e2e-open"), ...EMPTY_PATCH },
    "test",
    { ...EMPTY_PATCH, ...patch }
  ).pipe(
    Effect.match({
      onFailure: (error) => error.reason,
      onSuccess: () => "resolved",
    })
  );

const bootRefusal = (exit: Exit.Exit<Brain, unknown>) =>
  Exit.match(exit, {
    onSuccess: () => "booted",
    onFailure: (cause) => {
      const failure = Cause.squash(cause);

      return failure instanceof ConfigError ? failure.reason : String(failure);
    },
  });

const PROXY_PATCH: Partial<BrainSettingsPatch> = {
  authMode: Option.some("proxy"),
  trustedProxyHeader: Option.some("remote-user"),
  trustedProxyUser: Option.some("owner"),
};

describe("Cairn hardening end to end", () => {
  it.live(
    "trusts a proxy's login header only from loopback or a listed proxy and refuses an open ambient bind",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-proxy-");
        const proxy = yield* bootBrain({
          dataDir: path.join(dir, "proxy"),
          patch: {
            ...PROXY_PATCH,
            trustedProxyIps: Option.some(["10.20.30.40"]),
          },
        });
        const claimFrom = (address: string) =>
          proxy.server.authGate
            .authenticate(
              HttpServerRequest.fromWeb(
                new Request(`${proxy.server.baseUrl}/api/auth/whoami`, {
                  headers: { "remote-user": "owner" },
                })
              ).modify({ remoteAddress: Option.some(address) })
            )
            .pipe(Effect.map(Option.isSome));
        const claims = {
          loopback: yield* claimFrom("127.0.0.1"),
          listed: yield* claimFrom("10.20.30.40"),
          listedMapped: yield* claimFrom("::ffff:10.20.30.40"),
          spoofedBridge: yield* claimFrom("172.17.0.5"),
          spoofedLan: yield* claimFrom("192.168.1.77"),
        };
        const overLoopback = yield* send(
          `${proxy.server.baseUrl}/api/auth/whoami`,
          { headers: { "remote-user": "owner" } }
        );

        yield* proxy.stop;

        const openBind = { listenHost: Option.some("0.0.0.0") };
        const refusals = {
          openProxy: yield* configRefusal(path.join(dir, "open"), {
            ...PROXY_PATCH,
            ...openBind,
          }),
          listedProxy: yield* configRefusal(path.join(dir, "open"), {
            ...PROXY_PATCH,
            ...openBind,
            trustedProxyIps: Option.some(["10.20.30.40"]),
          }),
          badProxyIp: yield* configRefusal(path.join(dir, "open"), {
            ...PROXY_PATCH,
            trustedProxyIps: Option.some(["proxy.example.test"]),
          }),
          openTailscale: yield* configRefusal(path.join(dir, "open"), {
            ...openBind,
            authMode: Option.some("tailscale"),
            owner: Option.some("owner@example.test"),
          }),
        };
        const refusedBoot = yield* bootBrain({
          dataDir: path.join(dir, "open-boot"),
          patch: { ...PROXY_PATCH, ...openBind },
        }).pipe(Effect.exit);

        expect({
          claims,
          overLoopback: overLoopback.status,
          refusals,
          refusedBoot: bootRefusal(refusedBoot),
        }).toStrictEqual({
          claims: {
            loopback: true,
            listed: true,
            listedMapped: true,
            spoofedBridge: false,
            spoofedLan: false,
          },
          overLoopback: 200,
          refusals: {
            openProxy: "proxy_open_bind",
            listedProxy: "resolved",
            badProxyIp: "invalid_value",
            openTailscale: "tailscale_open_bind",
          },
          refusedBoot: "proxy_open_bind",
        });
      }).pipe(Effect.scoped),
    HARDENING_LIMIT
  );

  it.live(
    "refuses a cross-origin or non-JSON domain write and a foreign Host before any route runs",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-csrf-");
        const projectId = ProjectId.make("p-e2e-csrf");
        const brain = yield* bootBrain({
          dataDir: path.join(dir, "brain"),
          patch: { authMode: Option.some("local") },
        });
        const { baseUrl } = brain.server;
        const { port } = new URL(baseUrl);
        const addProject = JSON.stringify({
          _tag: "Request",
          id: "1",
          tag: "AddProject",
          payload: {
            projectId,
            title: "Planted",
            root: dir,
            isScratch: false,
          },
          headers: [],
        });
        const domainWrite = (headers: Record<string, string>) =>
          rawStatus(`${baseUrl}/api/domain/`, {
            method: "POST",
            headers,
            body: addProject,
          });
        const domain = {
          foreignTextPlain: yield* domainWrite({
            origin: "https://evil.example",
            "content-type": "text/plain",
          }),
          foreignNdjson: yield* domainWrite({
            origin: "https://evil.example",
            "content-type": "application/x-ndjson",
          }),
          sameHostTextPlain: yield* domainWrite({
            "content-type": "text/plain",
          }),
          foreignHost: yield* domainWrite({
            host: `evil.example:${port}`,
            "content-type": "application/x-ndjson",
          }),
        };
        const project = yield* brain.access.run(
          Effect.gen(function* () {
            const projects = yield* Project;

            return (yield* projects.get(Project.ref(projectId)))._tag;
          })
        );
        const pairingCode = (headers: Record<string, string>) =>
          rawStatus(`${baseUrl}/api/auth/pairing-code`, {
            method: "POST",
            headers,
          });
        const pairing = {
          foreignHost: yield* pairingCode({ host: `evil.example:${port}` }),
          foreignOrigin: yield* pairingCode({
            origin: "https://evil.example",
          }),
          thisMachine: yield* pairingCode({}),
        };
        const descriptor = yield* rawStatus(`${baseUrl}/api/auth/descriptor`, {
          method: "GET",
          headers: { origin: "https://evil.example" },
        });
        const health = yield* rawStatus(`${baseUrl}/health`, {
          method: "GET",
          headers: { host: `evil.example:${port}` },
        });

        yield* brain.stop;

        expect({ domain, project, pairing, descriptor, health }).toStrictEqual({
          domain: {
            foreignTextPlain: 403,
            foreignNdjson: 403,
            sameHostTextPlain: 415,
            foreignHost: 403,
          },
          project: "Absent",
          pairing: { foreignHost: 403, foreignOrigin: 403, thisMachine: 200 },
          descriptor: 200,
          health: 200,
        });
      }).pipe(Effect.scoped),
    HARDENING_LIMIT
  );

  it.live(
    "runs an agent node on a child thread, records its spend and stops live nodes past the hard budget line",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-nodes-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-nodes"),
          threadId: ThreadId.make("t-e2e-nodes"),
        };
        const workflowId = WorkflowId.make("wf-e2e-nodes");
        const launchApproval = ApprovalId.make("wf-e2e-nodes-launch");
        const launchRunId = RunId.make("run-e2e-nodes");
        const scriptHash = ScriptHash.make("sha256-e2e-nodes");
        const budget: Budget = {
          maxListMicros: Option.none(),
          maxTokens: Option.some(10_000_000),
          warnPercent: 80,
        };
        const liveChild = ThreadId.make("t-e2e-nodes-live");
        const liveNode = NodeId.make("wf-e2e-nodes.live");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Nodes laptop");

        yield* withApi(brain, device.token, (api) =>
          addProjectThread(api, ids, root)
        );
        yield* harnessIdle(brain, ids.threadId);
        yield* brain.access.run(
          Effect.gen(function* () {
            const workflows = yield* Workflow;

            yield* workflows.send(
              new ProposeWorkflow({
                workflowId,
                threadId: ids.threadId,
                origin: Option.none(),
                launchRunId,
                approvalId: launchApproval,
                name: Title.make("Nodes"),
                description: "Run nodes against a budget",
                envelope: {
                  scriptHash,
                  models: [{ spec: FAUX_MODEL, write: false }],
                  modes: ["auto"],
                  maxNodes: 4,
                  budget,
                },
                callSites: [],
                phases: [],
              })
            );
          })
        );
        yield* requestApproval(brain, launchApproval, ids.threadId, {
          _tag: "workflow_launch",
          workflowId,
          scriptHash,
          nodeCount: 4,
          budget,
          plan: Option.none(),
        });
        yield* withApi(brain, device.token, (api) =>
          api.AnswerWorkflowLaunch(
            {
              approvalId: launchApproval,
              workflowId,
              decision: "go",
              note: Option.none(),
              budget: Option.none(),
              decider: Option.none(),
            },
            { consistency: "strong" }
          )
        );
        yield* eventually(
          "the workflow to be approved",
          workflowRecord(brain, workflowId),
          (record) =>
            Option.exists(record, (found) => found.status === "approved")
        );
        yield* sendToWorkflow(
          brain,
          new BeginWorkflow({ workflowId, runId: launchRunId, scriptHash })
        );
        yield* respond(brain, [
          textTurn("The node surveyed the repository."),
          textTurn("The node surveyed the repository."),
        ]);

        const outcome = yield* brain.nodes.run({
          name: "agent",
          workflowId,
          threadId: Option.some(ids.threadId),
          taskId: 7,
          args: {
            workflowId,
            prompt: "Survey the repository.",
            label: "Survey",
            phase: null,
            model: null,
          },
        });
        const afterNode = yield* eventually(
          "the agent node to settle done",
          workflowRecord(brain, workflowId),
          (record) =>
            Option.exists(record, (found) =>
              found.nodes.some(
                (node) =>
                  node.nodeId === NodeId.make("wf-e2e-nodes.n7") &&
                  node.status === "done" &&
                  node.spent.tokens > 0
              )
            )
        );
        const ranNode = Option.getOrThrow(afterNode).nodes.find(
          (node) => node.nodeId === NodeId.make("wf-e2e-nodes.n7")
        );
        const nodeChild = yield* launchedThread(
          brain,
          device.token,
          ThreadId.make("wf-e2e-nodes.c7")
        );
        const outside = yield* brain.nodes.run({
          name: "agent",
          workflowId,
          threadId: Option.some(ids.threadId),
          taskId: 8,
          args: { workflowId, prompt: "Use another model.", model: "x/y" },
        });

        yield* brain.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads
              .send(
                new RequestLaunch({
                  threadId: liveChild,
                  projectId: ids.projectId,
                  lineage: Option.some({
                    parentThreadId: ids.threadId,
                    rootThreadId: ids.threadId,
                    relation: "workflow_node",
                  }),
                  launch: {
                    title: Option.none(),
                    model: Option.some(FAUX_MODEL),
                    workspace: projectCheckout,
                    modeCeiling: "auto",
                    permissions: { mode: "auto", allow: [] },
                    budget: NO_LIMIT_BUDGET,
                  },
                  initialPrompt: Option.none(),
                  doneWhen: Option.none(),
                })
              )
              .pipe(asSystem("test"));
          })
        );
        yield* launchedThread(brain, device.token, liveChild);
        yield* sendToWorkflow(
          brain,
          new ReserveNode({
            workflowId,
            nodeId: liveNode,
            phase: Option.none(),
            label: DisplayText.make("Live"),
            model: FAUX_MODEL,
            write: false,
            mode: "auto",
            briefId: Option.none(),
          })
        );
        yield* sendToWorkflow(
          brain,
          new SettleNode({
            workflowId,
            nodeId: liveNode,
            status: "running",
            childThreadId: Option.some(liveChild),
          })
        );
        yield* sendToWorkflow(
          brain,
          new RecordSpend({
            workflowId,
            nodeId: liveNode,
            receipt: unpriced(8_000_000),
          })
        );

        const softNotice = yield* eventually(
          "the soft line notice to reach the parent",
          brain.pi.readEntries(ids.threadId),
          (entries) =>
            entries.some(
              (entry) =>
                entry.kind === NOTE_ENTRY_KIND &&
                JSON.stringify(entry.data).includes("BudgetNotice")
            )
        );

        yield* sendToWorkflow(
          brain,
          new RecordSpend({
            workflowId,
            nodeId: liveNode,
            receipt: unpriced(2_000_000),
          })
        );

        const stopped = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the live node child to be stopped",
            api.ThreadDetailView.get(liveChild),
            (detail) =>
              Option.exists(threadOf(detail), (thread) => thread.stopRequested)
          )
        );
        const spentReserve = yield* sendToWorkflow(
          brain,
          new ReserveNode({
            workflowId,
            nodeId: NodeId.make("wf-e2e-nodes.after"),
            phase: Option.none(),
            label: DisplayText.make("After"),
            model: FAUX_MODEL,
            write: false,
            mode: "auto",
            briefId: Option.none(),
          })
        );
        const spentAgent = yield* brain.nodes.run({
          name: "agent",
          workflowId,
          threadId: Option.some(ids.threadId),
          taskId: 9,
          args: { workflowId, prompt: "One more." },
        });
        const verify = yield* brain.nodes.run({
          name: "verify",
          workflowId,
          threadId: Option.some(ids.threadId),
          taskId: 10,
          args: { workflowId, result: "", claim: "It worked" },
        });
        const final = Option.getOrThrow(
          yield* eventually(
            "both budget lines to be crossed",
            workflowRecord(brain, workflowId),
            (record) =>
              Option.exists(
                record,
                (found) => found.softLineCrossed && found.hardLineCrossed
              )
          )
        );

        yield* brain.stop;

        expect({
          outcome,
          node:
            ranNode === undefined
              ? undefined
              : {
                  status: ranNode.status,
                  child: ranNode.childThreadId,
                  spent: ranNode.spent.tokens > 0,
                },
          childLineage: Option.map(
            Option.flatMap(threadOf(nodeChild), (thread) => thread.lineage),
            (lineage) => [lineage.parentThreadId, lineage.relation]
          ),
          outside: [outside.status, outside.reason],
          softNotice: softNotice.length > 0,
          stopped: Option.map(
            threadOf(stopped),
            (thread) => thread.stopRequested
          ),
          lines: [final.softLineCrossed, final.hardLineCrossed],
          spentReserve: Exit.match(spentReserve, {
            onSuccess: () => "reserved",
            onFailure: (cause) => String(Cause.squash(cause)),
          }).includes("BudgetSpent"),
          spentAgent: [spentAgent.status, spentAgent.reason],
          verify: verify.value,
        }).toStrictEqual({
          outcome: {
            status: "ok",
            value: "The node surveyed the repository.",
            reason: null,
            node: "wf-e2e-nodes.n7",
          },
          node: {
            status: "done",
            child: Option.some(ThreadId.make("wf-e2e-nodes.c7")),
            spent: true,
          },
          childLineage: Option.some([ids.threadId, "workflow_node"]),
          outside: [
            "refused",
            "The node falls outside the approved envelope (model).",
          ],
          softNotice: true,
          stopped: Option.some(true),
          lines: [true, true],
          spentReserve: true,
          spentAgent: ["refused", "The workflow's budget is spent."],
          verify: {
            verdict: "failed",
            reason: "The node gave no result to check.",
          },
        });
      }).pipe(Effect.scoped),
    HARDENING_LIMIT
  );

  it.live(
    "runs a subagent's registered done_when command in its workspace and reports the check to the parent",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-done-when-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-done-when"),
          threadId: ThreadId.make("t-e2e-done-when"),
        };
        const child = ThreadId.make("t-e2e-done-when-child");
        const briefId = ApprovalId.make("brief-e2e-done-when");

        mkdirSync(root);
        writeFileSync(path.join(root, "DONE"), "yes\n");

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Done-when laptop");

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.ConfigureCapacity({ maxSlots: 1 });
            yield* addProjectThread(api, ids, root);
          })
        );
        yield* harnessIdle(brain, ids.threadId);
        yield* brain.doneWhen.register(child, "test -f DONE && echo checked");
        yield* requestApproval(brain, briefId, ids.threadId, {
          _tag: "subagent_brief",
          title: Title.make("Check"),
          task: DisplayText.make("Make sure DONE exists"),
          model: Option.none(),
          mode: "full-access",
          budget: NO_LIMIT_BUDGET,
          workspace: projectCheckout,
        });
        yield* withApi(brain, device.token, (api) =>
          api.ApproveAndReserveSubagent(
            {
              approvalId: briefId,
              parentThreadId: ids.threadId,
              childThreadId: child,
              note: Option.none(),
              budget: Option.none(),
              decider: Option.none(),
            },
            { consistency: "strong" }
          )
        );
        yield* launchedThread(brain, device.token, child);
        yield* harnessIdle(brain, child);
        yield* respond(
          brain,
          ["launch note", "subagent turn", "settlement note"].map(() =>
            textTurn("DONE is there.")
          )
        );
        yield* postJson(
          `${brain.server.baseUrl}/api/threads/${child}/messages`,
          { text: "Check for DONE." },
          bearer(device.token)
        );

        const notes = yield* eventually(
          "a settlement note carrying the done_when check",
          brain.pi.readEntries(ids.threadId),
          (entries) =>
            entries.some(
              (entry) =>
                entry.kind === NOTE_ENTRY_KIND &&
                JSON.stringify(entry.data).includes('"status":"met"')
            )
        );
        const checked = notes
          .filter((entry) => entry.kind === NOTE_ENTRY_KIND)
          .map((entry) => JSON.stringify(entry.data))
          .find((data) => data.includes('"status":"met"'));

        yield* brain.stop;

        expect({
          child: checked?.includes(child),
          detail: checked?.includes("checked"),
        }).toStrictEqual({ child: true, detail: true });
      }).pipe(Effect.scoped),
    HARDENING_LIMIT
  );
});
