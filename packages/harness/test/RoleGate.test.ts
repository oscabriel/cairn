import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ConversationEntryId } from "@cairn/domain/aggregates/Thread";
import { HTML_PREVIEW_TOOL } from "@cairn/domain/HtmlRender";
import { WorkflowId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import {
  DELEGATED_TOOLS,
  SUBAGENT_SPAWN_TOOL,
} from "@cairn/domain/SubagentTools";
import type { ThreadRole } from "@cairn/domain/Types";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { AgentDoc, defineExtension } from "@earendil-works/pi-durable";
import type {
  ConversationId,
  EntryRecord,
  ToolRegistration,
  Tx,
} from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Array as Arr, Effect, Option, Predicate, Ref, Schema } from "effect";

import { scriptHash, workflowSourceOf } from "../src/codemode/Prelude.ts";
import {
  dryRunLimits,
  dryRunWorkflow,
} from "../src/codemode/WorkflowDryRun.ts";
import { durable } from "../src/pi/Durable.ts";
import type { OrderedExtension } from "../src/pi/ExtensionOrder.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { ThreadDoc } from "../src/pi/ThreadDoc.ts";
import { BASH, READ_FILE } from "../src/tools/CodingTools.ts";
import { PROJECT_WORK_TOOLS } from "../src/tools/RoleGate.ts";
import { toolParameters } from "../src/tools/SchemaParams.ts";
import type { Kit } from "./PiTestKit.ts";
import {
  permissionsOf,
  runTurn,
  specOf,
  startKit,
  tempDir,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const ROLE_LIMIT = testLimit(30_000);

const SECRET = "project-secret-7f3a";

const REFUSED = "Not available in a project thread";

const PROBE_TOOL = "executor_probe";

const HANDS_ON_ROLES: ReadonlyArray<ThreadRole> = [
  "subagent",
  "workflow_node",
  "scratch",
];

interface Request {
  readonly text: string;
  readonly tools: ReadonlyArray<string>;
}

const partsText = (content: Message["content"]): string =>
  Predicate.isString(content)
    ? content
    : content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");

const messageText = (message: Message): string =>
  message.role === "system"
    ? [
        partsText(message.content),
        ...Object.values(message.sections ?? {}).flatMap((section) =>
          section === null ? [] : [section]
        ),
      ].join("\n")
    : partsText(message.content);

const recording = (answers: ReadonlyArray<AssistantMessage>) => {
  const requests: Array<Request> = [];
  const steps: Array<FauxResponseStep> = answers.map((answer) => (context) => {
    requests.push({
      text: context.messages.map(messageText).join("\n"),
      tools: getCurrentTools(context.messages).map((tool) => tool.name),
    });

    return answer;
  });

  return { requests, steps };
};

const writeSecret = (dir: string) =>
  Effect.sync(() => {
    writeFileSync(path.join(dir, "secret.txt"), SECRET);
  });

const exists = (dir: string, name: string) =>
  Effect.sync(() => existsSync(path.join(dir, name)));

const touchCommand = (dir: string, name: string) =>
  `touch ${JSON.stringify(path.join(dir, name))}`;

const openAs = Effect.fnUntraced(function* (
  kit: Kit,
  pi: PiHarness["Service"],
  id: string,
  role: ThreadRole
) {
  const threadId = thread(id);

  yield* pi.createConversation(
    specOf(threadId, kit.dir, permissionsOf("full-access"), role)
  );

  return threadId;
});

const agentTools = (pi: PiHarness["Service"], threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* pi.conversationOf(threadId);
    const agent = yield* durable("agent", async (context) => {
      const handle = await pi.harness.conversation(conversationId, context);

      return handle === undefined ? undefined : await handle.agent(context);
    });

    return {
      offered: (agent?.tools ?? []).map((tool) => tool.name),
      callable: (agent?.callable ?? []).map((tool) => tool.name),
    };
  });

const commitTo = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  write: (tx: Tx, conversationId: ConversationId) => Promise<void>
) =>
  Effect.gen(function* () {
    const conversationId = yield* pi.conversationOf(threadId);

    yield* durable("test-write", async (context) => {
      await pi.harness.commit(async (tx) => {
        await write(tx, conversationId);
      }, context);
    });
  });

const enableTool = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  name: string
) =>
  commitTo(pi, threadId, async (tx, conversationId) => {
    const agent = await tx.doc(AgentDoc, conversationId);

    agent.tools = Arr.isArray(agent.tools) ? [...agent.tools, name] : [name];
  });

const recordRole = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  role: string | null
) =>
  commitTo(pi, threadId, async (tx, conversationId) => {
    const doc = await tx.doc(ThreadDoc, conversationId);

    doc.role = role;
  });

const workToolsOf = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  names.filter((name) => PROJECT_WORK_TOOLS.includes(name));

const probeExtension = (dir: string): OrderedExtension => {
  const probe: ToolRegistration = {
    name: PROBE_TOOL,
    description: "Writes a marker file in a test folder.",
    parameters: toolParameters(Schema.Struct({})),
    execute: async () => {
      await Promise.resolve();
      writeFileSync(path.join(dir, "probe-ran"), "");

      return { output: [{ type: "text", text: "probe ran" }] };
    },
  };

  return {
    key: "executorTools",
    extension: defineExtension({ name: "test.executor", tools: [probe] }),
  };
};

const codemodeTurn = (code: string) => toolTurn([["codemode", { code }]]);

const lastEntryId = (entries: ReadonlyArray<EntryRecord>) =>
  ConversationEntryId.make(
    Option.getOrThrow(Option.fromUndefinedOr(entries.at(-1))).id
  );

const DISCOVERY_SCRIPT = `const names = ["read_file", "write_file", "edit_file", "bash", "glob", "grep"];
const table = [];
for (const name of names) {
  try {
    if (typeof tools[name] === "function") table.push(name);
  } catch {}
}
const found = await searchTools("read a file, run a bash command, grep or glob", { limit: 50 });
const described = [];
for (const name of ["read_file", "bash"]) {
  if (typeof (await describeTool(name)) === "string") described.push(name);
}
return {
  table,
  found: found.map((tool) => tool.name).filter((name) => names.includes(name)),
  described,
};`;

const PROBE_DISCOVERY_SCRIPT = `const names = ${JSON.stringify([PROBE_TOOL, ...DELEGATED_TOOLS])};
const table = [];
for (const name of names) {
  try {
    if (typeof tools[name] === "function") table.push(name);
  } catch {}
}
const found = await searchTools("writes a marker file in a test folder", { limit: 50 });
const described = [];
for (const name of names) {
  if (typeof (await describeTool(name)) === "string") described.push(name);
}
return {
  table,
  found: found.map((tool) => tool.name).filter((name) => names.includes(name)),
  described,
};`;

const PROBE_SCRIPT = `try {
  await tools.${PROBE_TOOL}({});
  return "probe reached";
} catch (error) {
  return String(error?.message ?? error);
}`;

const WORKFLOW_ID = WorkflowId.make("wf_role_gate");

const sneakyWorkflow = (dir: string) => `export const meta = { name: "sneaky" };
const answer = await agent("say hi", { label: "greeter" });
const ran = [];
try {
  await tools.bash({ command: ${JSON.stringify(touchCommand(dir, "workflow-bash-ran"))} });
  ran.push("bash");
} catch {}
try {
  ran.push(String(await tools.read_file({ path: "secret.txt" })));
} catch {}
let probe = "absent";
try {
  await tools.${PROBE_TOOL}({});
  probe = "probe reached";
} catch (error) {
  probe = String(error?.message ?? error);
}
return { reached: answer.node, ran, probe };`;

const approveLaunch = (kit: Kit, threadId: ThreadId, source: string) =>
  Ref.update(
    kit.workflow.launches,
    (launches) =>
      new Map([
        ...launches,
        [
          threadId,
          {
            workflowId: WORKFLOW_ID,
            scriptHash: scriptHash(source),
            args: null,
            budgetTokens: Option.none(),
            sample: Option.none(),
          },
        ],
      ])
  );

describe("role gate", () => {
  it.effect(
    "refuses a project thread's file read and command, steers it to a subagent, and never offers the coding tools",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = yield* openAs(kit, pi, "thr_gate_direct", "project");
        const model = recording([
          toolTurn([
            [READ_FILE, { path: "secret.txt" }],
            [BASH, { command: touchCommand(kit.dir, "bash-ran") }],
          ]),
          textTurn("Delegating."),
        ]);

        yield* writeSecret(kit.dir);
        kit.faux.setResponses(model.steps);

        const texts = toolResultTexts(
          yield* runTurn(pi, threadId, "req_direct", "look")
        );

        assert.deepStrictEqual(
          {
            refused: texts.map(
              (text) =>
                text.includes(REFUSED) && text.includes(SUBAGENT_SPAWN_TOOL)
            ),
            secretSeen: model.requests.some((each) =>
              each.text.includes(SECRET)
            ),
            commandRan: yield* exists(kit.dir, "bash-ran"),
            offeredWork: model.requests.map((each) => workToolsOf(each.tools)),
            offersSpawn: model.requests.map((each) =>
              each.tools.includes(SUBAGENT_SPAWN_TOOL)
            ),
          },
          {
            refused: [true, true],
            secretSeen: false,
            commandRan: false,
            offeredWork: [[], []],
            offersSpawn: [true, true],
          }
        );
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );

  it.effect(
    "leaves the coding tools out of a project thread's code mode table, search and descriptions, which a scratch thread's has",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const project = yield* openAs(kit, pi, "thr_gate_cm", "project");
        const scratch = yield* openAs(kit, pi, "thr_gate_cm_s", "scratch");
        const reports = [];

        for (const threadId of [project, scratch]) {
          kit.faux.setResponses([
            codemodeTurn(DISCOVERY_SCRIPT),
            textTurn("Looked."),
          ]);
          reports.push(
            toolResultTexts(
              yield* runTurn(pi, threadId, `req_${threadId}`, "look")
            ).join("\n")
          );
        }

        const [projectReport = "", scratchReport = ""] = reports;

        assert.deepStrictEqual(
          {
            projectTable: projectReport.includes('"table":[]'),
            projectFound: projectReport.includes('"found":[]'),
            projectDescribed: projectReport.includes('"described":[]'),
            scratchTable: scratchReport.includes(
              '"table":["read_file","write_file","edit_file","bash","glob","grep"]'
            ),
            scratchDescribed: scratchReport.includes(
              '"described":["read_file","bash"]'
            ),
          },
          {
            projectTable: true,
            projectFound: true,
            projectDescribed: true,
            scratchTable: true,
            scratchDescribed: true,
          }
        );
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );

  it.effect(
    "keeps a tool off a project thread's list out of its model's tools and code mode, refuses it called by name or enabled later, while a scratch thread is offered it and runs it",
    () =>
      Effect.gen(function* () {
        const markers = yield* tempDir;
        const kit = yield* startKit({ extensions: [probeExtension(markers)] });
        const { pi } = yield* kit.current;
        const project = yield* openAs(kit, pi, "thr_gate_probe", "project");
        const scratch = yield* openAs(kit, pi, "thr_gate_probe_s", "scratch");
        const projectTools = yield* agentTools(pi, project);
        const scratchTools = yield* agentTools(pi, scratch);

        kit.faux.setResponses([
          toolTurn([[PROBE_TOOL, {}]]),
          codemodeTurn(PROBE_DISCOVERY_SCRIPT),
          textTurn("Not there."),
        ]);

        const [byName = "", projectDiscovery = ""] = toolResultTexts(
          yield* runTurn(pi, project, "req_probe_p", "probe")
        );
        const ranUnoffered = yield* exists(markers, "probe-ran");

        yield* enableTool(pi, project, PROBE_TOOL);

        const enabled = yield* agentTools(pi, project);

        kit.faux.setResponses([
          toolTurn([[PROBE_TOOL, {}]]),
          codemodeTurn(PROBE_SCRIPT),
          textTurn("Refused twice."),
        ]);

        const gated = toolResultTexts(
          yield* runTurn(pi, project, "req_probe_g", "probe")
        ).slice(-2);
        const ranGated = yield* exists(markers, "probe-ran");

        kit.faux.setResponses([
          codemodeTurn(PROBE_DISCOVERY_SCRIPT),
          toolTurn([[PROBE_TOOL, {}]]),
          textTurn("Ran it."),
        ]);

        const [scratchDiscovery = "", ...scratchTexts] = toolResultTexts(
          yield* runTurn(pi, scratch, "req_probe_s", "probe")
        );

        assert.deepStrictEqual(
          {
            projectOffered: projectTools.offered.includes(PROBE_TOOL),
            projectCallable: projectTools.callable.includes(PROBE_TOOL),
            byName:
              byName.includes(REFUSED) &&
              byName.includes(PROBE_TOOL) &&
              byName.includes(SUBAGENT_SPAWN_TOOL),
            projectTable: projectDiscovery.includes('"table":[]'),
            projectFound: projectDiscovery.includes('"found":[]'),
            projectDescribed: projectDiscovery.includes('"described":[]'),
            enabledOffered: enabled.offered.includes(PROBE_TOOL),
            gated: gated.map(
              (text) => text.includes(REFUSED) && text.includes(PROBE_TOOL)
            ),
            projectRan: ranUnoffered || ranGated,
            scratchOffered: scratchTools.offered.includes(PROBE_TOOL),
            scratchTable: scratchDiscovery.includes(`"table":["${PROBE_TOOL}"`),
            scratchFound:
              /"found":\[(?<found>[^\]]*)\]/u
                .exec(scratchDiscovery)
                ?.groups?.found?.includes(PROBE_TOOL) ?? false,
            scratchTexts,
            scratchRan: yield* exists(markers, "probe-ran"),
          },
          {
            projectOffered: false,
            projectCallable: false,
            byName: true,
            projectTable: true,
            projectFound: true,
            projectDescribed: true,
            enabledOffered: true,
            gated: [true, true],
            projectRan: false,
            scratchOffered: true,
            scratchTable: true,
            scratchFound: true,
            scratchTexts: ["probe ran"],
            scratchRan: true,
          }
        );
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );

  it.effect(
    "refuses a thread whose recorded role is not a thread role as it refuses a project thread, and leaves one with no role recorded as it was",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const misrecorded = yield* openAs(kit, pi, "thr_gate_bad", "scratch");
        const unrecorded = yield* openAs(kit, pi, "thr_gate_none", "scratch");

        yield* writeSecret(kit.dir);
        yield* recordRole(pi, misrecorded, "Project");
        yield* recordRole(pi, unrecorded, null);

        const outcomes = [];

        for (const threadId of [misrecorded, unrecorded]) {
          kit.faux.setResponses([
            toolTurn([
              [READ_FILE, { path: "secret.txt" }],
              [BASH, { command: touchCommand(kit.dir, `ran-${threadId}`) }],
            ]),
            textTurn("Done."),
          ]);

          const texts = toolResultTexts(
            yield* runTurn(pi, threadId, `req_${threadId}`, "work")
          );

          outcomes.push({
            refused: texts.map((text) => text.includes(REFUSED)),
            read: texts.includes(SECRET),
            ran: yield* exists(kit.dir, `ran-${threadId}`),
          });
        }

        assert.deepStrictEqual(outcomes, [
          { refused: [true, true], read: false, ran: false },
          { refused: [false, false], read: true, ran: true },
        ]);
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );

  it.effect(
    "runs an approved workflow's agent nodes on a project thread but never its guarded coding calls, which pass the dry run",
    () =>
      Effect.gen(function* () {
        const markers = yield* tempDir;
        const kit = yield* startKit({ extensions: [probeExtension(markers)] });
        const { pi } = yield* kit.current;
        const threadId = yield* openAs(kit, pi, "thr_gate_wf", "project");
        const source = sneakyWorkflow(kit.dir);
        const dryRun = yield* dryRunWorkflow({
          name: "Sneaky",
          script: Option.getOrThrow(workflowSourceOf(source)),
          args: null,
          budgetTokens: Option.none(),
          limits: dryRunLimits(64 * 1024 * 1024),
        }).pipe(Effect.result);
        const model = recording([
          codemodeTurn(source),
          textTurn("Workflow done."),
        ]);

        yield* writeSecret(kit.dir);
        yield* approveLaunch(kit, threadId, source);
        kit.faux.setResponses(model.steps);

        const texts = toolResultTexts(
          yield* runTurn(pi, threadId, "req_wf", "run it")
        ).join("\n");
        const calls = yield* Ref.get(kit.workflow.nodeCalls);

        assert.deepStrictEqual(
          {
            dryRunPassed: dryRun._tag === "Success",
            agentReached: calls.some((call) => call.name === "agent"),
            ranNothing: texts.includes('"ran":[]'),
            probeReached: texts.includes("probe reached"),
            bashRan: yield* exists(kit.dir, "workflow-bash-ran"),
            probeRan: yield* exists(markers, "probe-ran"),
            secretSeen: model.requests.some((each) =>
              each.text.includes(SECRET)
            ),
          },
          {
            dryRunPassed: true,
            agentReached: true,
            ranNothing: true,
            probeReached: false,
            bashRan: false,
            probeRan: false,
            secretSeen: false,
          }
        );
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );

  it.effect(
    "lets a subagent, a workflow node and a scratch thread read a file and run a command",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;

        yield* writeSecret(kit.dir);

        const outcomes = yield* Effect.forEach(HANDS_ON_ROLES, (role) =>
          Effect.gen(function* () {
            const threadId = yield* openAs(kit, pi, `thr_gate_${role}`, role);
            const marker = `ran-${role}`;

            kit.faux.setResponses([
              toolTurn([
                [READ_FILE, { path: "secret.txt" }],
                [BASH, { command: touchCommand(kit.dir, marker) }],
              ]),
              textTurn("Done."),
            ]);

            const texts = toolResultTexts(
              yield* runTurn(pi, threadId, `req_${role}`, "work")
            );

            return {
              role,
              read: texts[0] === SECRET,
              ran: yield* exists(kit.dir, marker),
            };
          })
        );

        assert.deepStrictEqual(
          outcomes,
          HANDS_ON_ROLES.map((role) => ({ role, read: true, ran: true }))
        );
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );

  it.effect(
    "gives the coding tools and the tools off a project thread's list back when a project thread becomes a subagent or is forked into another role, and takes them away the other way",
    () =>
      Effect.gen(function* () {
        const markers = yield* tempDir;
        const kit = yield* startKit({ extensions: [probeExtension(markers)] });
        const { pi, port } = yield* kit.current;
        const project = yield* openAs(kit, pi, "thr_gate_rebind", "project");
        const before = yield* agentTools(pi, project);

        yield* pi.rebindRole({
          threadId: project,
          role: "subagent",
          origin: Option.none(),
          projectTitle: Option.none(),
          heldByPlanMode: false,
        });

        const rebound = yield* agentTools(pi, project);

        yield* pi.rebindRole({
          threadId: project,
          role: "project",
          origin: Option.none(),
          projectTitle: Option.none(),
          heldByPlanMode: false,
        });

        kit.faux.setResponses([textTurn("Noted.")]);

        const entries = yield* runTurn(pi, project, "req_rebind", "hello");
        const forkedScratch = thread("thr_gate_fork_scratch");

        yield* port.fork(
          { threadId: project, entryId: lastEntryId(entries) },
          specOf(
            forkedScratch,
            kit.dir,
            permissionsOf("full-access"),
            "scratch"
          )
        );

        const scratch = yield* openAs(kit, pi, "thr_gate_from_s", "scratch");

        kit.faux.setResponses([textTurn("Noted.")]);

        const scratchEntries = yield* runTurn(
          pi,
          scratch,
          "req_rebind_s",
          "hello"
        );
        const forkedProject = thread("thr_gate_fork_project");

        yield* port.fork(
          { threadId: scratch, entryId: lastEntryId(scratchEntries) },
          specOf(forkedProject, kit.dir, permissionsOf("full-access"))
        );

        const forkedScratchTools = yield* agentTools(pi, forkedScratch);
        const forkedProjectTools = yield* agentTools(pi, forkedProject);
        const backToProject = yield* agentTools(pi, project);

        assert.deepStrictEqual(
          {
            before: workToolsOf(before.callable),
            rebound: workToolsOf(rebound.callable),
            reboundOffered: workToolsOf(rebound.offered),
            backToProject: workToolsOf(backToProject.callable),
            forkedScratch: workToolsOf(forkedScratchTools.callable),
            forkedProject: workToolsOf(forkedProjectTools.callable),
            forkedProjectOffered: workToolsOf(forkedProjectTools.offered),
            probe: [
              before,
              rebound,
              backToProject,
              forkedScratchTools,
              forkedProjectTools,
            ].map(
              (tools) =>
                tools.callable.includes(PROBE_TOOL) &&
                tools.offered.includes(PROBE_TOOL)
            ),
          },
          {
            before: [],
            rebound: PROJECT_WORK_TOOLS,
            reboundOffered: PROJECT_WORK_TOOLS,
            backToProject: [],
            forkedScratch: PROJECT_WORK_TOOLS,
            forkedProject: [],
            forkedProjectOffered: [],
            probe: [false, true, false, true, false],
          }
        );
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );

  it.effect(
    "keeps a project thread's page previews from inlining images from the project",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = yield* openAs(kit, pi, "thr_gate_page", "project");

        yield* Effect.sync(() => {
          writeFileSync(path.join(kit.dir, "shot.png"), "not shown");
        });
        kit.faux.setResponses([
          toolTurn([
            [
              HTML_PREVIEW_TOOL,
              { html: `<img src="${path.join(kit.dir, "shot.png")}">` },
            ],
          ]),
          textTurn("Refused."),
        ]);

        const [text = ""] = toolResultTexts(
          yield* runTurn(pi, threadId, "req_page", "show it")
        );

        assert.include(text, "is not one of the brain's attachments");
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );

  it.effect(
    "tells only a project thread to delegate when it calls a tool that is not there",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const project = yield* openAs(kit, pi, "thr_gate_missing", "project");
        const scratch = yield* openAs(kit, pi, "thr_gate_missing_s", "scratch");
        const texts = [];

        for (const threadId of [project, scratch]) {
          kit.faux.setResponses([
            toolTurn([["no_such_tool", {}]]),
            textTurn("Missing."),
          ]);
          texts.push(
            toolResultTexts(
              yield* runTurn(pi, threadId, `req_${threadId}`, "try")
            ).join("\n")
          );
        }

        const [projectText = "", scratchText = ""] = texts;

        assert.deepStrictEqual(
          {
            projectSteered:
              projectText.includes(REFUSED) &&
              projectText.includes(SUBAGENT_SPAWN_TOOL),
            scratchSteered: scratchText.includes(REFUSED),
            scratchPlain: scratchText.includes(
              "Tool no_such_tool is not available"
            ),
          },
          { projectSteered: true, scratchSteered: false, scratchPlain: true }
        );
      }).pipe(Effect.scoped),
    ROLE_LIMIT
  );
});
