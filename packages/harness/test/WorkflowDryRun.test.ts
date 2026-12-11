import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { WORKFLOW_PLAN_TOOL } from "@cairn/domain/SubagentTools";
import { ModelSpec, Title } from "@cairn/domain/Types";
import type { LaunchDecision } from "@cairn/domain/Types";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it, layer } from "@effect/vitest";
import { Effect, FileSystem, Layer, Option, Queue, Ref, Schema } from "effect";

import { workflowSourceOf } from "../src/codemode/Prelude.ts";
import type { WorkflowSource } from "../src/codemode/Prelude.ts";
import {
  BUILT_IN_RECIPES,
  PROJECT_RECIPES_DIR,
  RecipeName,
  resolveRecipe,
} from "../src/codemode/Recipes.ts";
import { COUNCIL_RECIPE } from "../src/codemode/recipes/CouncilRecipe.ts";
import {
  DRY_RUN_ANSWER,
  dryRunLimits,
  dryRunWorkflow,
} from "../src/codemode/WorkflowDryRun.ts";
import type {
  DryRunLimits,
  DryRunSite,
} from "../src/codemode/WorkflowDryRun.ts";
import { WorkflowProposer } from "../src/codemode/WorkflowPlanTool.ts";
import type { WorkflowProposal } from "../src/codemode/WorkflowPlanTool.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  permissionsOf,
  request,
  specOf,
  startKit,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const DRY_RUN_LIMIT = testLimit(20_000);

const LIMITS = dryRunLimits(64 * 1024 * 1024);

const decodeRecipeName = Schema.decodeSync(RecipeName);

const sourceOf = (text: string): WorkflowSource =>
  Option.getOrThrow(workflowSourceOf(text));

const dryRun = (
  text: string,
  args: Schema.Json = null,
  limits: DryRunLimits = LIMITS
) =>
  dryRunWorkflow({
    name: "Beds",
    script: sourceOf(text),
    args,
    budgetTokens: Option.none(),
    limits,
  });

const lineOf = (text: string, needle: string): number =>
  text.split("\n").findIndex((line) => line.includes(needle)) + 1;

const agentColumnOn = (text: string, line: number): number =>
  (text.split("\n")[line - 1] ?? "").indexOf("agent(") + 1;

const siteAt = (
  line: number,
  column: number,
  rest: Partial<DryRunSite>
): DryRunSite => ({
  line,
  column,
  model: Option.none(),
  label: "Node",
  phase: Option.none(),
  runs: 1,
  bounded: true,
  ...rest,
});

const PIPELINE = `export const meta = { name: "beds" };
phase("Look");
const found = await pipeline(["north", "south", "east"],
  (bed) => agent("Survey the " + bed + " bed.", { label: "Survey", model: "faux/faux-2" }),
  (answer) => agent("Check this survey: " + answer, { label: "Check" })
);
return found;`;

const THROWS = `export const meta = { name: "parse" };
const answer = await agent("List the beds as JSON.");
const beds = JSON.parse(answer);
return beds;`;

describe("a workflow's dry run", () => {
  it.effect(
    "reports both agent() sites of a pipeline with their line:column, model, phase and runs",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(PIPELINE);

        assert.deepStrictEqual(plan, {
          sites: [
            siteAt(4, agentColumnOn(PIPELINE, 4), {
              model: Option.some(ModelSpec.make("faux/faux-2")),
              label: "Survey",
              phase: Option.some(Title.make("Look")),
              runs: 3,
            }),
            siteAt(5, agentColumnOn(PIPELINE, 5), {
              label: "Check",
              phase: Option.some(Title.make("Look")),
              runs: 3,
            }),
          ],
          nodeCount: 6,
          unbounded: false,
          estimate: { tokensLow: 600_000, tokensHigh: 6_000_000 },
        });
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "places a call on the meta line or spread over lines at its agent(, labels it and reads the args",
    () =>
      Effect.gen(function* () {
        const text = `export const meta = { name: "one" }; const done = await agent("Read " + args.path + " closely.\\nThen say so.");
return done;`;
        const spread = `export const meta = { name: "spread" };
const done = await agent(
  "Read " + args.path,
  { label: "Read " + args.path }
);
return done;`;
        const plan = yield* dryRun(text, { path: "src/beds" });
        const spreadPlan = yield* dryRun(spread, { path: "src/beds" });

        assert.deepStrictEqual(
          [plan.sites, spreadPlan.sites],
          [
            [
              siteAt(1, text.indexOf("agent(") + 1, {
                label: "Read src/beds closely.",
              }),
            ],
            [siteAt(2, agentColumnOn(spread, 2), { label: "Read src/beds" })],
          ]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses a script that throws during the dry run, with its line and error",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(dryRun(THROWS));

        assert.deepStrictEqual(
          [refused.reason, refused.line],
          ["script_failed", Option.some(lineOf(THROWS, "JSON.parse"))]
        );
        assert.include(refused.message, "failed at line 3: ");
        assert.include(refused.message, DRY_RUN_ANSWER);
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses a script that starts no node",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          dryRun(`export const meta = { name: "none" };\nreturn 1;`)
        );

        assert.strictEqual(refused.reason, "no_nodes");
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "stops at its node cap and says the count depends on the data",
    () =>
      Effect.gen(function* () {
        const text = `export const meta = { name: "many" };
await pipeline([1, 2, 3, 4, 5], (n) => agent("Item " + n, { label: "Item" }));
await agent("Sum up.", { label: "Sum" });`;
        const plan = yield* dryRun(text, null, { ...LIMITS, nodeCap: 2 });

        assert.deepStrictEqual(
          [
            plan.nodeCount,
            plan.unbounded,
            plan.sites.map((site) => [site.label, site.runs, site.bounded]),
          ],
          [
            2,
            true,
            [
              ["Item", 2, false],
              ["Sum", 1, false],
            ],
          ]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "dry-runs the built-in council with its args, and refuses it without a question at the line that throws",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(COUNCIL_RECIPE, {
          question: "Which bed first?",
          advisors: ["faux/faux-1", "faux/faux-2", null],
        });
        const oneModel = yield* dryRun(COUNCIL_RECIPE, {
          question: "Which bed first?",
          advisors: [null, null, null],
        });
        const missing = yield* Effect.flip(dryRun(COUNCIL_RECIPE, {}));

        assert.deepStrictEqual(
          oneModel.sites.map((site) => [site.label, site.runs]),
          [
            ["Advisor 1 to Advisor 3", 3],
            ["Verdict", 1],
          ]
        );

        assert.deepStrictEqual(
          plan.sites.map((site) => [
            site.line,
            site.label,
            Option.getOrNull(site.model),
            Option.getOrNull(site.phase),
            site.runs,
          ]),
          [
            [
              lineOf(COUNCIL_RECIPE, "You are advisor"),
              "Advisor 1",
              "faux/faux-1",
              "Reports",
              1,
            ],
            [
              lineOf(COUNCIL_RECIPE, "You are advisor"),
              "Advisor 2",
              "faux/faux-2",
              "Reports",
              1,
            ],
            [
              lineOf(COUNCIL_RECIPE, "You are advisor"),
              "Advisor 3",
              null,
              "Reports",
              1,
            ],
            [
              lineOf(COUNCIL_RECIPE, 'label: "Verdict"'),
              "Verdict",
              null,
              "Verdict",
              1,
            ],
          ]
        );
        assert.deepStrictEqual(
          [missing.reason, missing.line],
          [
            "script_failed",
            Option.some(lineOf(COUNCIL_RECIPE, "council needs args.question")),
          ]
        );
        assert.include(missing.message, "council needs args.question");
      }),
    DRY_RUN_LIMIT
  );
});

const columnOf = (text: string, line: number, needle: string): number =>
  (text.split("\n")[line - 1] ?? "").indexOf(needle) + 1;

const TEMPLATE_AFTER_CALL = `export const meta = { name: "templates" };
phase("Survey");
const survey = await agent("Survey the beds.", { label: "Survey" });
phase("Verdict");
const verdict = await agent(\`Judge the survey.
Say what to plant first.\`, { label: "Verdict" });
return [survey, verdict];`;

const TEMPLATE_ALONE = `export const meta = { name: "template" };
const verdict = await agent(\`Judge the beds.
Say what to plant first.\`);
return verdict;`;

const TEMPLATE_ON_META = `export const meta = { name: "meta" }; const verdict = await agent(\`Judge the beds.
Say what to plant first.\`);
return verdict;`;

const NESTED = `export const meta = { name: "nested" };
const sum = await agent("Sum up: " + await agent("Find the beds", { label: "Find" }), { label: "Sum" });
return sum;`;

const LONG_CALL = `export const meta = { name: "long" };
const long = await agent(
  [
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
  ].join(" "),
  { label: "Long" }
);
return long;`;

const DECOYS = `export const meta = { name: "decoys" };
/* agent("in a comment") */ log("agent( in a string"); const looked = await agent(\`Look at \${await agent("the north bed", { label: "North" })}\`, { label: "Look" });
return looked;`;

const STAGE_THROWS = `export const meta = { name: "stages" };
const used = await pipeline(["a", "b"],
  (bed) => agent("List the " + bed + " bed as JSON."),
  (answer) => JSON.parse(answer),
  (parsed) => agent("Use " + parsed.length + " plants.")
);
return used;`;

const THUNK_THROWS = `export const meta = { name: "thunks" };
const both = await parallel([
  async () => JSON.parse(await agent("List the beds as JSON.")),
]);
return both;`;

describe("a workflow's dry run places every call site", () => {
  it.effect(
    "keeps a template prompt after another call as its own site, with its own phase",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(TEMPLATE_AFTER_CALL);

        assert.deepStrictEqual(plan.sites, [
          siteAt(3, columnOf(TEMPLATE_AFTER_CALL, 3, "agent("), {
            label: "Survey",
            phase: Option.some(Title.make("Survey")),
          }),
          siteAt(5, columnOf(TEMPLATE_AFTER_CALL, 5, "agent("), {
            label: "Verdict",
            phase: Option.some(Title.make("Verdict")),
          }),
        ]);
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "places a template prompt at its agent(, alone or on the meta line",
    () =>
      Effect.gen(function* () {
        const alone = yield* dryRun(TEMPLATE_ALONE);
        const onMeta = yield* dryRun(TEMPLATE_ON_META);

        assert.deepStrictEqual(
          [alone.sites, onMeta.sites],
          [
            [
              siteAt(2, columnOf(TEMPLATE_ALONE, 2, "agent("), {
                label: "Judge the beds.",
              }),
            ],
            [
              siteAt(1, columnOf(TEMPLATE_ON_META, 1, "agent("), {
                label: "Judge the beds.",
              }),
            ],
          ]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "gives a nested call and its outer call a site each",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(NESTED);

        assert.deepStrictEqual(plan.sites, [
          siteAt(2, columnOf(NESTED, 2, 'agent("Find'), { label: "Find" }),
          siteAt(2, columnOf(NESTED, 2, "agent("), { label: "Sum" }),
        ]);
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "places a call whose arguments run past ten lines at its agent(",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(LONG_CALL);

        assert.deepStrictEqual(plan.sites, [
          siteAt(2, columnOf(LONG_CALL, 2, "agent("), { label: "Long" }),
        ]);
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "passes over agent( in comments and strings, and finds a call inside a template",
    () =>
      Effect.gen(function* () {
        const plan = yield* dryRun(DECOYS);

        assert.deepStrictEqual(plan.sites, [
          siteAt(2, columnOf(DECOYS, 2, 'agent("the north'), {
            label: "North",
          }),
          siteAt(2, columnOf(DECOYS, 2, "agent(`"), { label: "Look" }),
        ]);
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "places a call through another name on its line, inside the script",
    () =>
      Effect.gen(function* () {
        const text = `export const meta = { name: "alias" }; const ask = agent; const first = await ask(\`Judge the beds.
Say what to plant first.\`);
const second = await ask("Check the verdict.");
return [first, second];`;
        const plan = yield* dryRun(text);

        assert.deepStrictEqual(
          plan.sites.map((site) => [
            site.line,
            site.column >= 1 &&
              site.column <= (text.split("\n")[site.line - 1] ?? "").length,
            site.label,
          ]),
          [
            [1, true, "Judge the beds."],
            [3, true, "Check the verdict."],
          ]
        );
      }),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses a pipeline() stage or a parallel() thunk that throws on the placeholder, at its line",
    () =>
      Effect.gen(function* () {
        const stage = yield* Effect.flip(dryRun(STAGE_THROWS));
        const thunk = yield* Effect.flip(dryRun(THUNK_THROWS));

        assert.deepStrictEqual(
          [stage.reason, stage.line, thunk.reason, thunk.line],
          [
            "script_failed",
            Option.some(lineOf(STAGE_THROWS, "JSON.parse")),
            "script_failed",
            Option.some(lineOf(THUNK_THROWS, "JSON.parse")),
          ]
        );
      }),
    DRY_RUN_LIMIT
  );
});

const PROJECT_RECIPE = `export const meta = { name: "tidy", description: "Tidy each bed." };
const answer = await agent("Tidy the " + args.bed + " bed.", { label: "Tidy" });
return answer;`;

const projectWith = (dir: string, files: Readonly<Record<string, string>>) => {
  const folder = path.join(dir, PROJECT_RECIPES_DIR);

  mkdirSync(folder, { recursive: true });

  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(folder, name), text);
  }
};

const tempFolder = Effect.flatMap(FileSystem.FileSystem, (files) =>
  files.makeTempDirectoryScoped({ prefix: "cairn-recipes-" })
);

layer(NodeServices.layer)("recipes", (test) => {
  test.effect(
    "resolves a built-in recipe, and a project recipe under .cairn/workflows/ by its meta.name",
    () =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const dir = yield* tempFolder;

        projectWith(dir, {
          "tidy-up.js": PROJECT_RECIPE,
          "notes.txt": "not a recipe",
          "broken.js": "return 1;",
        });

        const council = yield* resolveRecipe(
          files,
          Option.none(),
          decodeRecipeName("council")
        );
        const tidy = yield* resolveRecipe(
          files,
          Option.some(dir),
          decodeRecipeName("tidy")
        );

        assert.deepStrictEqual(
          [council.origin, council.source, tidy],
          [
            "built-in",
            COUNCIL_RECIPE,
            {
              name: decodeRecipeName("tidy"),
              origin: "project",
              path: Option.some(
                path.join(dir, PROJECT_RECIPES_DIR, "tidy-up.js")
              ),
              source: PROJECT_RECIPE,
            },
          ]
        );
        assert.deepStrictEqual(
          BUILT_IN_RECIPES.map((recipe) => recipe.name),
          ["council", "fan-out"]
        );
      }).pipe(Effect.scoped),
    DRY_RUN_LIMIT
  );

  test.effect(
    "refuses an unknown recipe and says where it looked",
    () =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const dir = yield* tempFolder;

        projectWith(dir, { "tidy-up.js": PROJECT_RECIPE });

        const missing = yield* Effect.flip(
          resolveRecipe(files, Option.some(dir), decodeRecipeName("weed"))
        );

        assert.deepStrictEqual(missing.looked, [
          "the built-in recipes (council, fan-out)",
          `${path.join(dir, PROJECT_RECIPES_DIR)}${path.sep}`,
        ]);
        assert.include(missing.message, "No recipe is named weed.");
        assert.include(missing.message, path.join(dir, PROJECT_RECIPES_DIR));
      }).pipe(Effect.scoped),
    DRY_RUN_LIMIT
  );
});

const recordingProposer = Effect.map(
  Queue.unbounded<WorkflowProposal>(),
  (seen) => ({
    seen,
    layer: Layer.succeed(
      WorkflowProposer,
      WorkflowProposer.of({
        propose: (proposal) => Effect.asVoid(Queue.offer(seen, proposal)),
        status: () => Effect.succeed([]),
      })
    ),
  })
);

const submit = (pi: PiHarness["Service"], threadId: ThreadId, text: string) =>
  pi.submitTurn({
    threadId,
    requestId: request(`req_${threadId}`),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some(text),
    attachments: [],
  });

const goOn = (decision: LaunchDecision) => ({
  _tag: "Answered" as const,
  kind: "workflow_launch" as const,
  answer: {
    _tag: "workflow_launch" as const,
    decision,
    note: Option.none(),
    budget: Option.none(),
  },
});

const lastResult = (entries: ReadonlyArray<EntryRecord>): string =>
  toolResultTexts(entries).at(-1) ?? "";

describe("workflow_plan with a dry run", () => {
  it.effect(
    "proposes a project recipe with its args and call sites, starts no node, and gives its script on Go",
    () =>
      Effect.gen(function* () {
        const proposals = yield* recordingProposer;
        const kit = yield* startKit({ proposer: proposals.layer });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_dry_recipe");

        projectWith(kit.dir, { "tidy.js": PROJECT_RECIPE });
        yield* pi.createConversation({
          ...specOf(threadId, kit.dir),
          permissions: permissionsOf("full-access"),
        });
        kit.faux.setResponses([
          toolTurn([
            [
              WORKFLOW_PLAN_TOOL,
              {
                name: "Tidy",
                description: "Tidy the north bed.",
                recipe: " tidy ",
                args: { bed: "north" },
              },
            ],
          ]),
          textTurn("Answered."),
        ]);
        yield* submit(pi, threadId, "Tidy the north bed.");

        const proposal = yield* Queue.take(proposals.seen);
        const nodeCalls = yield* Ref.get(kit.workflow.nodeCalls);
        const binds = yield* Ref.get(kit.workflow.binds);

        yield* pi.signalApproval({
          threadId,
          approvalId: proposal.approvalId,
          key: request("sig_dry_recipe"),
          signal: goOn("go"),
        });
        yield* pi.waitForIdle(threadId);

        const answer = lastResult(yield* pi.readEntries(threadId));

        assert.deepStrictEqual(
          {
            args: proposal.args,
            hash: proposal.scriptHash,
            sites: proposal.callSites,
            nodeCount: proposal.nodeCount,
            nodeCalls,
            binds,
          },
          {
            args: Option.some({ bed: "north" }),
            hash: sourceOf(PROJECT_RECIPE).hash,
            sites: [
              siteAt(2, agentColumnOn(PROJECT_RECIPE, 2), { label: "Tidy" }),
            ],
            nodeCount: 1,
            nodeCalls: [],
            binds: [],
          }
        );
        assert.isTrue(answer.startsWith(`Go: workflow ${proposal.workflowId}`));
        assert.isTrue(answer.endsWith(PROJECT_RECIPE));
      }).pipe(Effect.scoped),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses to give a recipe on Go when its file changed after it was proposed",
    () =>
      Effect.gen(function* () {
        const proposals = yield* recordingProposer;
        const kit = yield* startKit({ proposer: proposals.layer });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_dry_recipe_changed");

        projectWith(kit.dir, { "tidy.js": PROJECT_RECIPE });
        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([
          toolTurn([
            [
              WORKFLOW_PLAN_TOOL,
              {
                name: "Tidy",
                description: "Tidy the north bed.",
                recipe: "tidy",
                args: { bed: "north" },
              },
            ],
          ]),
          textTurn("Answered."),
        ]);
        yield* submit(pi, threadId, "Tidy the north bed.");

        const proposal = yield* Queue.take(proposals.seen);

        projectWith(kit.dir, {
          "tidy.js": PROJECT_RECIPE.replace("Tidy the ", "Weed the "),
        });
        yield* pi.signalApproval({
          threadId,
          approvalId: proposal.approvalId,
          key: request("sig_dry_recipe_changed"),
          signal: goOn("go"),
        });
        yield* pi.waitForIdle(threadId);

        const answer = lastResult(yield* pi.readEntries(threadId));

        assert.include(answer, "recipe tidy changed after it was proposed");
        assert.notInclude(answer, "Weed the ");
      }).pipe(Effect.scoped),
    DRY_RUN_LIMIT
  );

  it.effect(
    "refuses a script that throws in its dry run with its line, and proposes nothing",
    () =>
      Effect.gen(function* () {
        const proposals = yield* recordingProposer;
        const kit = yield* startKit({ proposer: proposals.layer });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_dry_throws");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([
          toolTurn([
            [
              WORKFLOW_PLAN_TOOL,
              { name: "Parse", description: "Parse the beds.", script: THROWS },
            ],
            [
              WORKFLOW_PLAN_TOOL,
              { name: "Weed", description: "Weed the beds.", recipe: "weed" },
            ],
            [
              WORKFLOW_PLAN_TOOL,
              {
                name: "Both",
                description: "Both at once.",
                script: THROWS,
                recipe: "council",
              },
            ],
          ]),
          textTurn("Going on."),
        ]);
        yield* submit(pi, threadId, "Parse the beds.");
        yield* pi.waitForIdle(threadId);

        const [thrown = "", weed = "", both = ""] = toolResultTexts(
          yield* pi.readEntries(threadId)
        );

        assert.include(
          thrown,
          "The dry run of workflow Parse failed at line 3:"
        );
        assert.isTrue(thrown.endsWith("Nothing was proposed."));
        assert.include(weed, "No recipe is named weed.");
        assert.include(weed, path.join(kit.dir, PROJECT_RECIPES_DIR));
        assert.include(both, "a script or a recipe, exactly one of them");
        assert.strictEqual(yield* Queue.size(proposals.seen), 0);
        assert.deepStrictEqual(yield* Ref.get(kit.workflow.nodeCalls), []);
      }).pipe(Effect.scoped),
    DRY_RUN_LIMIT
  );
});
