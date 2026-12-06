import { DEFAULT_BUDGET } from "@cairn/protocol/Spend";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Result, Schema } from "effect";

import { Approvals } from "../../brain/CairnDocs.ts";
import { CodeMode } from "../../brain/CodeMode.ts";
import { messageText } from "../../brain/CommitFeed.ts";
import { durableRunner } from "../../brain/Durable.ts";
import type {
  WorkflowItemState,
  WorkflowsState,
} from "../../brain/WorkflowsDoc.ts";
import { WorkflowsDoc } from "../../brain/WorkflowsDoc.ts";
import { testLimit } from "../../EventuallyTestKit.ts";
import { RESULT_TOOL_NAME, ResultTool } from "../../models/ResultTool.ts";
import { taskOf } from "../../subagents/Delivery.ts";
import { NO_DEFAULT_BUDGET } from "../../usage/DefaultBudget.ts";
import { HOLD_RETRY_MILLIS } from "../WorkflowBudget.ts";
import { ledgerProblems } from "../WorkflowDocs.ts";
import type { NodeItemState } from "../WorkflowDocs.ts";
import { NO_PROJECT_RECIPES } from "../WorkflowPlanTool.ts";
import {
  codemodeResultText,
  KIT_MODEL,
  KIT_SPEC,
  KitLayer,
  openKit,
  pause,
  plant,
  plantDefaults,
  respond as kitRespond,
  runScript,
} from "../WorkflowTestKit.ts";
import type { KitBrain, PlantInput } from "../WorkflowTestKit.ts";
import {
  NO_HOLD,
  NO_WORKFLOW_FAULTS,
  workflowExtension,
} from "../WorkflowTools.ts";
import type { ModelResolver } from "../WorkflowTools.ts";
import { BUILT_IN_RECIPES, recipeReference } from "./BuiltInRecipes.ts";

const context = BACKGROUND_CONTEXT;

const WF = "wf-council";

const COUNCIL = BUILT_IN_RECIPES.get("council") ?? "";

const NODE_MODELS = [
  "advisor",
  "advisor-1",
  "advisor-2",
  "advisor-forkfail",
  "advisor-fail",
  "judge",
  "judge-fail",
  "judge-settle",
  "advisor-slow",
] as const;

const resolveModel: ModelResolver = async (spec) => {
  const name = spec.replace(/^faux\//u, "");

  return await Promise.resolve(
    NODE_MODELS.some((model) => model === name)
      ? Result.succeed({
          spec,
          provider: KIT_MODEL.provider,
          modelId: name,
          thinkingLevel: Option.none(),
        })
      : Result.fail(
          `ModelSpecs.resolve refused "${spec}": it is not in the model catalog.`
        )
  );
};

interface Seen {
  readonly model: string;
  readonly pass: "report" | "matrix" | "resumed" | "fresh";
  readonly inputs: ReadonlyArray<string>;
}

const REPORT = (n: string) => ({
  recommendation: `Recommendation ${n}`,
  evidence: [{ claim: `claim-${n}`, sources: [`src-${n}`] }],
  assumptions: [{ assumption: `assumption-${n}`, status: "checked" }],
  risks: [`risk-${n}`],
  confidence: { level: "medium", reason: "faux" },
  challengeClaims: [],
  ownerDecisions: [`decide-${n}`],
  changeMyMind: "evidence",
});

const MATRIX = (settle: boolean) => ({
  agreements: ["both care"],
  disputed: [
    { claimId: "c1", claim: "claim-1", madeBy: 1, challenge: "weak" },
    { claimId: "c2", claim: "claim-2", madeBy: 2, challenge: "untested" },
  ],
  evidenceCanSettle: settle,
});

const RESPONSES = (packet: string) => ({
  responses: [
    {
      claimId: /"claimId":"(?<id>c\d)"/u.exec(packet)?.groups?.id ?? "none",
      disposition: "owner-decision",
      reason: "faux",
      sources: [],
    },
  ],
  recommendationChanged: false,
  outOfScopeFindings: [],
});

const submit = (result: { [key: string]: JsonValue }, id: string) =>
  fauxAssistantMessage(
    fauxToolCall(RESULT_TOOL_NAME, { result, divergence: "None" }, { id }),
    { stopReason: "toolUse" }
  );

const failed = () =>
  fauxAssistantMessage(fauxText(""), {
    stopReason: "error",
    errorMessage: "faux: the provider refused the request",
  });

const passOf = (text: string): Seen["pass"] => {
  if (text.includes("Your earlier report")) {
    return "fresh";
  }

  if (/^Pass \d/u.test(text)) {
    return "resumed";
  }

  return text.includes("independent advisor reports") ? "matrix" : "report";
};

const councilModel =
  (seen: Array<Seen>): FauxResponseFactory =>
  async (transcript, _options, _state, model) => {
    if (model.id === KIT_MODEL.modelId) {
      return kitRespond(transcript);
    }

    const messages: ReadonlyArray<Message> = transcript.messages;
    const lastInput = messages.findLastIndex((m) => m.role === "user");
    const last = messages[lastInput];
    const input = last === undefined ? "" : messageText(last);
    const pass = passOf(input);
    const sinceInput = messages.slice(lastInput + 1);

    if (sinceInput.some((m) => m.role === "toolResult")) {
      return fauxAssistantMessage(fauxText("submitted"));
    }

    const inputs = messages.flatMap((m) =>
      m.role === "user" ? [messageText(m)] : []
    );

    seen.push({ model: model.id, pass, inputs });

    const continues = inputs.length > 1;

    if (model.id === "advisor-slow" && continues) {
      await pause(3000);
    }

    if (
      model.id === "advisor-fail" ||
      model.id === "judge-fail" ||
      (model.id === "advisor-forkfail" && continues)
    ) {
      return failed();
    }

    const id = `${pass}-${String(lastInput)}`;

    const advisor = /You are advisor (?<n>\d)/u.exec(input)?.groups?.n ?? "?";

    if (pass === "report") {
      return submit(REPORT(advisor), id);
    }

    return pass === "matrix"
      ? submit(MATRIX(model.id === "judge-settle"), id)
      : submit(RESPONSES(input), id);
  };

const CouncilResult = Schema.Struct({
  pass1: Schema.Array(Schema.NullOr(Schema.Json)),
  matrix: Schema.NullOr(Schema.Json),
  pass2: Schema.Array(
    Schema.NullOr(
      Schema.Struct({
        advisor: Schema.Finite,
        fallback: Schema.NullOr(Schema.String),
        answer: Schema.Json,
      })
    )
  ),
  pass3: Schema.NullOr(Schema.Array(Schema.Json)),
  ownerDecisions: Schema.Array(Schema.String),
  roster: Schema.Array(
    Schema.Struct({
      advisor: Schema.Finite,
      model: Schema.NullOr(Schema.String),
      report: Schema.Boolean,
      crossExam: Schema.Array(Schema.String),
    })
  ),
});

type CouncilResult = typeof CouncilResult.Type;

const decodeCouncil = Schema.decodeUnknownOption(
  Schema.fromJsonString(CouncilResult)
);

interface Run {
  readonly row: WorkflowItemState;
  readonly nodes: ReadonlyArray<NodeItemState>;
  readonly council: Option.Option<CouncilResult>;
  readonly resultText: string;
  readonly seen: ReadonlyArray<Seen>;
  readonly problems: ReadonlyArray<string>;
}

const councilOf = (text: string): Option.Option<CouncilResult> =>
  decodeCouncil(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));

const resultOf = (run: Run): CouncilResult =>
  Option.getOrThrowWith(
    run.council,
    () => new Error(`not a council result: ${run.resultText}`)
  );

const endedRow = async (
  brain: KitBrain,
  ms: number
): Promise<Readonly<WorkflowsState> | undefined> => {
  const until = performance.now() + testLimit(ms);

  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const ledger = await brain.harness.snapshot(
      WorkflowsDoc,
      brain.root,
      context
    );

    const state = ledger?.items[WF]?.state;

    if (
      performance.now() > until ||
      state === "finished" ||
      state === "failed" ||
      state === "stopped"
    ) {
      return ledger;
    }

    // oxlint-disable-next-line no-await-in-loop
    await pause(20);
  }
};

const council = (
  args: { [key: string]: JsonValue },
  options: {
    readonly plant?: Partial<PlantInput>;
    readonly source?: string;
    readonly stop?: string;
  } = {}
) =>
  Effect.gen(function* () {
    const codemode = yield* CodeMode;
    const results = yield* ResultTool;
    const seen: Array<Seen> = [];

    const faux = fauxProvider({
      provider: KIT_MODEL.provider,
      models: [{ id: KIT_MODEL.modelId }, ...NODE_MODELS.map((id) => ({ id }))],
      tokensPerSecond: 50_000,
    });

    faux.setResponses(Array.from({ length: 500 }, () => councilModel(seen)));

    const models = createModels();

    models.setProvider(faux.provider);

    const registry = createRegistry();

    registry.install(codemode.extension.extension);
    registry.install(
      workflowExtension({
        run: yield* durableRunner,
        resolveModel,
        plan: {
          dryRun: async () =>
            await Promise.resolve(
              Result.fail("the council test plants its launch")
            ),
          projectRecipe: NO_PROJECT_RECIPES,
          defaults: NO_DEFAULT_BUDGET,
        },
        faults: NO_WORKFLOW_FAULTS,
        hold: NO_HOLD,
        holdRetryMillis: HOLD_RETRY_MILLIS,
      }).extension
    );
    registry.install(results.extension.extension);

    const brain = yield* Effect.acquireRelease(
      Effect.promise(
        async () =>
          await openKit(new MemoryStorage(), { models, registry }, context)
      ),
      (open) =>
        Effect.promise(async () => {
          await open.harness.close(context);
        })
    );

    yield* plant(
      brain,
      options.source ?? COUNCIL,
      { ...plantDefaults(WF), args, budget: DEFAULT_BUDGET, ...options.plant },
      context
    );

    return yield* Effect.promise(async (): Promise<Run> => {
      const stopping = { running: options.stop !== undefined };

      const stopper = (async () => {
        while (stopping.running) {
          // oxlint-disable-next-line no-await-in-loop
          const ledger = await brain.harness.snapshot(
            WorkflowsDoc,
            brain.root,
            context
          );

          const node = Object.values(ledger?.items[WF]?.nodes ?? {}).find(
            (each) =>
              each.label === options.stop &&
              each.state === "running" &&
              each.nestedTaskId !== null
          );

          if (node?.nestedTaskId !== undefined && node.nestedTaskId !== null) {
            // oxlint-disable-next-line no-await-in-loop
            await brain.harness.abortTask(taskOf(node.nestedTaskId), context);
            stopping.running = false;
          }

          // oxlint-disable-next-line no-await-in-loop
          await pause(5);
        }
      })();

      await runScript(
        brain,
        options.source ?? recipeReference("council"),
        "run-1",
        context
      );

      await brain.harness.waitForIdle(context);
      stopping.running = false;
      await stopper;

      const ledger: Readonly<WorkflowsState> = (await endedRow(
        brain,
        5000
      )) ?? { items: {} };

      const row = ledger.items[WF];

      if (row === undefined) {
        throw new Error("the council's row is gone");
      }

      const approvals = await brain.harness.snapshot(
        Approvals,
        brain.root,
        context
      );

      const resultText = await codemodeResultText(brain, context);

      return {
        row,
        nodes: Object.values(row.nodes).toSorted((a, b) => a.index - b.index),
        council: councilOf(resultText),
        resultText,
        seen,
        problems: ledgerProblems(ledger, approvals?.items ?? {}).map(
          (problem) => `${problem.nodeId}: ${problem.problem}`
        ),
      };
    });
  }).pipe(Effect.scoped, Effect.provide(KitLayer));

const ARGS = {
  question: "Should the brain keep one SQLite file per project?",
  scope: "apps/server/src/brain",
  advisors: ["faux/advisor-1", "faux/advisor-2"],
  judge: "faux/judge",
};

const labelsOf = (run: Run) =>
  run.nodes.map((node) => [node.label, node.state, node.phase]);

const nodeOf = (run: Run, label: string): NodeItemState => {
  const found = run.nodes.find((node) => node.label === label);

  assert.isDefined(found, `no node ${label}`);

  return found ?? run.nodes[0];
};

describe("the council recipe on a faux model", () => {
  it.live(
    "launched by name, is five nodes: two reports, a claim matrix and two resumed cross-examinations",
    () =>
      Effect.gen(function* () {
        const run = yield* council(ARGS);

        assert.deepStrictEqual(run.problems, []);
        assert.strictEqual(run.row.state, "finished", run.resultText);
        assert.deepStrictEqual(labelsOf(run), [
          ["Advisor 1 report", "settled", "Reports"],
          ["Advisor 2 report", "settled", "Reports"],
          ["Claim matrix", "settled", "Matrix"],
          ["Advisor 1 pass 2", "settled", "Cross-examination"],
          ["Advisor 2 pass 2", "settled", "Cross-examination"],
        ]);
        assert.deepStrictEqual(
          run.row.phases.map((phase) => phase.title),
          ["Reports", "Matrix", "Cross-examination"]
        );

        assert.deepStrictEqual(
          run.nodes.map((node) => node.schemaAttempts),
          [1, 1, 1, 1, 1]
        );

        const result = resultOf(run);

        assert.deepStrictEqual(result.roster, [
          {
            advisor: 1,
            model: "faux/advisor-1",
            report: true,
            crossExam: ["resumed"],
          },
          {
            advisor: 2,
            model: "faux/advisor-2",
            report: true,
            crossExam: ["resumed"],
          },
        ]);
        assert.deepStrictEqual(
          result.pass2,
          [1, 2].map((advisor) => ({
            advisor,
            fallback: null,
            answer: RESPONSES(`"claimId":"c${String(advisor)}"`),
          }))
        );
        assert.deepStrictEqual(result.ownerDecisions, [
          "decide-1",
          "decide-2",
          "c1",
          "c2",
        ]);
        assert.isNull(result.pass3);
      })
  );

  it.live(
    "resumes each advisor in a fork of its own report's child, with a receipt of its own",
    () =>
      Effect.gen(function* () {
        const run = yield* council(ARGS);

        for (const advisor of [1, 2]) {
          const report = nodeOf(run, `Advisor ${String(advisor)} report`);
          const resumed = nodeOf(run, `Advisor ${String(advisor)} pass 2`);

          assert.notStrictEqual(resumed.conversationId, report.conversationId);
          assert.strictEqual(resumed.model, report.model);

          assert.strictEqual(resumed.receipt?.toolCalls, 1);
          assert.strictEqual(report.receipt?.toolCalls, 1);
        }

        const resumedRequests = run.seen.filter(
          (request) => request.pass === "resumed"
        );

        assert.strictEqual(resumedRequests.length, 2);

        for (const request of resumedRequests) {
          assert.strictEqual(request.inputs.length, 2);

          const own = /You are advisor (?<n>\d)/u.exec(request.inputs[0] ?? "")
            ?.groups?.n;

          assert.isDefined(own);
          assert.include(request.inputs[1], `"claimId":"c${own ?? ""}"`);
          assert.include(request.inputs[1], "Another advisor: ");
          assert.isFalse(
            request.inputs.some((text) =>
              text.includes(`You are advisor ${own === "1" ? "2" : "1"}`)
            )
          );
        }
      })
  );

  it.live("a third pass resumes the second pass's node", () =>
    Effect.gen(function* () {
      const run = yield* council(
        { ...ARGS, judge: "faux/judge-settle", maxPasses: 3 },
        { plant: { maxNodes: Option.some(7) } }
      );

      assert.strictEqual(run.row.state, "finished", run.resultText);
      assert.deepStrictEqual(
        run.nodes.map((node) => node.state),
        Array.from({ length: 7 }, () => "settled")
      );

      const third = run.seen.filter(
        (request) =>
          request.pass === "resumed" &&
          request.inputs.at(-1)?.startsWith("Pass 3") === true
      );

      assert.strictEqual(third.length, 2);

      for (const request of third) {
        assert.strictEqual(request.inputs.length, 3);
        assert.isTrue(request.inputs[1]?.startsWith("Pass 2"));
      }

      assert.deepStrictEqual(
        resultOf(run).roster.map((entry) => entry.crossExam),
        [
          ["resumed", "resumed"],
          ["resumed", "resumed"],
        ]
      );
    })
  );

  it.live(
    "with an advisor's report failed, stops after the first pass and returns what it has",
    () =>
      Effect.gen(function* () {
        const run = yield* council({
          ...ARGS,
          advisors: ["faux/advisor-1", "faux/advisor-fail"],
        });

        assert.deepStrictEqual(run.problems, []);
        assert.strictEqual(run.row.state, "finished", run.resultText);
        assert.deepStrictEqual(labelsOf(run), [
          ["Advisor 1 report", "settled", "Reports"],
          ["Advisor 2 report", "failed", "Reports"],
        ]);
        assert.deepStrictEqual(resultOf(run).pass1, [REPORT("1"), null]);
        assert.isNull(resultOf(run).matrix);
        assert.deepStrictEqual(resultOf(run).pass2, []);
        assert.include(
          Object.values(run.row.log).map((line) => line.text),
          "Fewer than two advisors reported; the council stops after its first pass."
        );
      })
  );

  it.live("with the claim matrix failed, returns the first pass only", () =>
    Effect.gen(function* () {
      const run = yield* council({ ...ARGS, judge: "faux/judge-fail" });

      assert.strictEqual(run.row.state, "finished", run.resultText);
      assert.deepStrictEqual(labelsOf(run), [
        ["Advisor 1 report", "settled", "Reports"],
        ["Advisor 2 report", "settled", "Reports"],
        ["Claim matrix", "failed", "Matrix"],
      ]);
      assert.deepStrictEqual(resultOf(run).pass1, [REPORT("1"), REPORT("2")]);
      assert.isNull(resultOf(run).matrix);
      assert.deepStrictEqual(resultOf(run).pass2, []);
    })
  );

  it.live(
    "with a third advisor's report failed, cross-examines the two that reported and leaves it null",
    () =>
      Effect.gen(function* () {
        const run = yield* council(
          {
            ...ARGS,
            advisors: ["faux/advisor-1", "faux/advisor-2", "faux/advisor-fail"],
          },
          { plant: { maxNodes: Option.some(7) } }
        );

        assert.strictEqual(run.row.state, "finished", run.resultText);
        assert.strictEqual(nodeOf(run, "Advisor 3 report").state, "failed");
        assert.isFalse(
          run.nodes.some((node) => node.label.startsWith("Advisor 3 pass"))
        );

        const { pass2, roster } = resultOf(run);

        assert.strictEqual(pass2.length, 3);
        assert.isNull(pass2[2]);
        assert.deepStrictEqual(
          roster.map((entry) => entry.crossExam),
          [["resumed"], ["resumed"], []]
        );
      })
  );

  it.live(
    "falls back to a fresh node, labelled, when an advisor's resumed node fails",
    () =>
      Effect.gen(function* () {
        const run = yield* council(
          { ...ARGS, advisors: ["faux/advisor-1", "faux/advisor-forkfail"] },
          { plant: { maxNodes: Option.some(7) } }
        );

        assert.deepStrictEqual(run.problems, []);
        assert.strictEqual(run.row.state, "finished", run.resultText);
        assert.deepStrictEqual(labelsOf(run), [
          ["Advisor 1 report", "settled", "Reports"],
          ["Advisor 2 report", "settled", "Reports"],
          ["Claim matrix", "settled", "Matrix"],
          ["Advisor 1 pass 2", "settled", "Cross-examination"],
          ["Advisor 2 pass 2", "failed", "Cross-examination"],
          ["Advisor 2 pass 2 (fresh)", "settled", "Cross-examination"],
        ]);

        assert.deepStrictEqual(
          resultOf(run).pass2.map((entry) =>
            entry === null ? "no entry" : entry.fallback
          ),
          [null, "fresh-context fallback, not true cross-exam"]
        );

        const fresh = run.seen.filter((request) => request.pass === "fresh");

        assert.strictEqual(fresh.length, 1);
        assert.strictEqual(fresh[0]?.inputs.length, 1);
        assert.include(fresh[0]?.inputs[0], JSON.stringify(REPORT("2")));
      })
  );

  it.live("a stopped cross-examination is null, with no fallback node", () =>
    Effect.gen(function* () {
      const run = yield* council(
        { ...ARGS, advisors: ["faux/advisor-slow", "faux/advisor-2"] },
        { plant: { maxNodes: Option.some(7) }, stop: "Advisor 1 pass 2" }
      );

      assert.strictEqual(run.row.state, "finished", run.resultText);
      assert.strictEqual(nodeOf(run, "Advisor 1 pass 2").state, "stopped");
      assert.isFalse(
        run.nodes.some((node) => node.label === "Advisor 1 pass 2 (fresh)")
      );

      assert.deepStrictEqual(resultOf(run).pass2[0], {
        advisor: 1,
        fallback: null,
        answer: null,
      });
    })
  );
});

const script = (body: string) =>
  `export const meta = {\n  name: "resume-check",\n  description: "Resume checks",\n};\n${body}`;

describe("agent's resume option", () => {
  it.live(
    "runs a resume that names no model on the launching thread's, as the plan's dry run records the call site",
    () =>
      Effect.gen(function* () {
        const run = yield* council(
          { advisors: ["faux/advisor-1"] },
          {
            plant: { maxNodes: Option.some(3) },
            source:
              script(`const first = await agent.full("You are advisor 1 of 1.", { model: args.advisors[0], label: "first", readonly: true });
const second = await agent.full("Pass 2. again", { resume: first.nodeId, label: "second" });
return { first: first.status, second: second.status };`),
          }
        );

        assert.strictEqual(run.row.state, "finished", run.resultText);
        assert.strictEqual(nodeOf(run, "first").model, "faux/advisor-1");
        assert.strictEqual(nodeOf(run, "second").model, KIT_SPEC);
      })
  );

  it.live(
    "refuses a node that is not settled, so the script sees a failure",
    () =>
      Effect.gen(function* () {
        const run = yield* council(
          { advisors: ["faux/advisor-fail"] },
          {
            plant: { maxNodes: Option.some(3) },
            source:
              script(`const first = await agent.full("You are advisor 1 of 1.", { model: args.advisors[0], label: "first" });
const second = await agent.full("Pass 2. again", { resume: first.nodeId, label: "second" });
return { first: first.status, second };`),
          }
        );

        assert.strictEqual(run.row.state, "finished", run.resultText);
        assert.deepStrictEqual(labelsOf(run), [["first", "failed", null]]);
        assert.include(run.resultText, "cannot resume node");
        assert.include(
          run.resultText,
          "it is failed, and only a settled node can be resumed"
        );
      })
  );
});
