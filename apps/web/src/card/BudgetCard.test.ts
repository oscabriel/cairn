// Scene tests for the budget on the request card (ADR 0047; review findings U-6, U-7):
//
// - a subagent's brief and a workflow's launch take a changed budget with Go: Change budget opens
//   dollars and tokens fields from the proposal's budget, the Budget line reads what Go will send,
//   and Go (or Run on 1 first) sends it as the answer's `launch`; a field that is not a budget
//   holds Go and says why, and Keep proposed sends none;
// - a budget raise reads as one: the scope by its title, what it spent against its line and the
//   line proposed, with Decline and Approve only, no tool line and no Allow for this thread.

import { ApprovalId } from "@cairn/protocol/Ids";
import { DEFAULT_BUDGET, Micros } from "@cairn/protocol/Spend";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Schema } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  cardLines,
  cardScene,
  expectContains,
  resolvedCheck,
  run,
  showing,
  step,
  threadId,
} from "./CardFixtures.ts";
import { RespondToRequest } from "./Command.ts";
import { RequestCardMessage } from "./Message.ts";

type Json = Schema.Json;

/** The budget the model proposed: two dollars at list price, no token line. */
const proposed = {
  ...DEFAULT_BUDGET,
  maxListMicros: Micros.make(2_000_000),
};

const record = (fields: { readonly [key: string]: Json }): Json => ({
  id: "b-1",
  toolTaskId: 1,
  tool: "subagent_spawn",
  kind: "brief",
  summary: "Count the files",
  status: "pending",
  askedAt: 1000,
  expiresAt: 9000,
  answeredAt: null,
  run: null,
  executorRequestId: null,
  payload: null,
  answer: null,
  decidedBy: null,
  reason: null,
  route: "user",
  escalatedAt: null,
  supersedes: null,
  started: null,
  briefHash: null,
  mirrorOf: null,
  ...fields,
});

const brief = record({
  payload: {
    type: "brief",
    title: "Count the files",
    task: "Count the TypeScript files under src.",
    why: "To size the port.",
    avoid: [],
    doneWhen: [
      { text: "The parent accepts the result.", judge: { kind: "user" } },
    ],
    workspace: "shared",
    base: null,
    writes: [],
    model: null,
    thinking: null,
    mode: "full-access",
    mayCommit: false,
    budget: proposed,
    resultSchema: null,
    wake: "answer",
    decisions: [],
  },
});

const launch = record({
  id: "w-1",
  tool: "workflow_plan",
  summary: "Review the port",
  payload: {
    type: "workflow",
    workflowId: "wf-1",
    name: "Review the port",
    description: "Reads each module and reviews it.",
    phases: [],
    scriptHash: "hash-1",
    scriptRef: "entry:1",
    args: null,
    callSites: [
      {
        spec: "faux/scripted:medium",
        label: "review",
        phase: null,
        schemaName: null,
        readonly: true,
        arms: "host",
        maxCount: null,
      },
    ],
    nodes: { count: 3, unbounded: false },
    estimate: null,
    envelope: {
      scriptHash: "hash-1",
      maxNodes: 3,
      maxConcurrent: 2,
      models: [{ spec: "faux/scripted:medium", readonly: true, arms: "host" }],
      modes: ["full-access"],
      writes: [],
      budget: proposed,
    },
  },
});

const raise = (payload: { readonly [key: string]: Json }): Json =>
  record({
    id: "r-1",
    tool: "budget_raise",
    kind: "tool-call",
    toolTaskId: 0,
    summary: "Raise the budget to $4.00 at API list price?",
    payload: {
      type: "budget-raise",
      scope: "01890a5d-ac96-774b-bcce-b302099a0001",
      from: proposed,
      to: { ...proposed, maxListMicros: 4_000_000 },
      ...payload,
    },
  });

const doc = (...records: ReadonlyArray<Json>): Json => ({
  items: Object.fromEntries(
    records.map((found, index) => [`r${index}`, found])
  ),
});

const bId = ApprovalId.make("b-1");

const wId = ApprovalId.make("w-1");

const rId = ApprovalId.make("r-1");

const goButton = HtmlLocator.role("button", { name: "Go" });

const changeBudget = HtmlLocator.role("button", { name: "Change budget" });

const dollars = HtmlLocator.label("Dollars at API list price");

const tokens = HtmlLocator.label("Tokens");

const raiseLines = Locator.testId("request-card-raise");

describe("the budget on the request card", () => {
  it("sends the budget the user set on a brief with Go, and the Budget line reads it", () => {
    cardScene(showing(doc(brief)), (s) => {
      expectContains(s, cardLines, "Budget$2.00 at API list price");
      s.click(changeBudget).expect(dollars).toHaveValue("2.00");
      s.type(dollars, "0.75").type(tokens, "120,000");
      expectContains(
        s,
        cardLines,
        "Budget$0.75 at API list price, 120,000 tokens (changed from $2.00 at API list price)"
      );
      s.click(goButton)
        .expectExact(
          RespondToRequest.make({
            threadId,
            approvalId: bId,
            decision: "accept",
            reason: Option.none(),
            answers: Option.none(),
            launch: Option.some({
              budget: {
                ...proposed,
                maxListMicros: Micros.make(750_000),
                maxTokens: 120_000,
              },
            }),
          })
        )
        .resolve(
          RespondToRequest,
          RequestCardMessage.SucceededRespondToRequest({ approvalId: bId })
        );
      assert.lengthOf(s.pending, 0);
    });
  });

  it("carries the changed budget on a launch's Run on 1 first", () => {
    const shown = step(
      showing(doc(launch)),
      RequestCardMessage.SucceededCheckModels({
        approvalId: wId,
        generation: 1,
        checks: resolvedCheck(
          "faux/scripted:medium",
          { provider: "faux", modelId: "scripted" },
          "medium"
        ),
      })
    ).model;

    cardScene(shown, (s) => {
      s.click(changeBudget)
        .type(dollars, "")
        .type(tokens, "50000")
        .click(HtmlLocator.role("button", { name: "Run on 1 first" }))
        .expectExact(
          RespondToRequest.make({
            threadId,
            approvalId: wId,
            decision: "accept_sample",
            reason: Option.none(),
            answers: Option.none(),
            launch: Option.some({
              budget: { ...proposed, maxListMicros: null, maxTokens: 50_000 },
            }),
          })
        )
        .resolve(
          RespondToRequest,
          RequestCardMessage.SucceededRespondToRequest({ approvalId: wId })
        );
      assert.lengthOf(s.pending, 0);
    });
  });

  it("holds Go on a field that is not a budget and says why; Keep proposed sends none", () => {
    cardScene(showing(doc(brief)), (s) => {
      s.click(changeBudget)
        .type(tokens, "lots")
        .expect(goButton)
        .toHaveAttribute("aria-disabled", "true");
      expectContains(
        s,
        Locator.testId("request-card-budget-hint"),
        "Tokens must be a whole number above zero"
      );
      s.click(HtmlLocator.role("button", { name: "Keep proposed budget" }))
        .expect(goButton)
        .toHaveAttribute("aria-disabled", false)
        .click(goButton)
        .expectExact(
          RespondToRequest.make({
            threadId,
            approvalId: bId,
            decision: "accept",
            reason: Option.none(),
            answers: Option.none(),
            launch: Option.none(),
          })
        )
        .resolve(
          RespondToRequest,
          RequestCardMessage.SucceededRespondToRequest({ approvalId: bId })
        );
    });

    // Go is refused by the update too, not only drawn disabled.
    const clicked = run(
      showing(doc(brief)),
      RequestCardMessage.ClickedChangeBudget({ approvalId: bId }),
      RequestCardMessage.ChangedBudgetDollars({
        approvalId: bId,
        value: "free",
      }),
      RequestCardMessage.ClickedAccept({ approvalId: bId, decision: "accept" })
    );

    assert.lengthOf(clicked.commands, 0);
    assert.isTrue(Option.isSome(clicked.model.failure));
  });

  it("reads a budget raise by its scope's title, its spend and the line proposed, with Decline and Approve only", () => {
    const shown = showing(
      doc(
        raise({
          title: "Fan out the review",
          spent: { tokens: 104_000, listMicros: 2_040_000 },
        })
      )
    );

    cardScene(shown, (s) => {
      expectContains(s, raiseLines, "ScopeFan out the review");
      expectContains(s, raiseLines, "Spent$2.04 of $2.00 at API list price");
      expectContains(s, raiseLines, "Raise to$4.00 at API list price");
      s.expect(Locator.testId("request-card-tool"))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Allow for this thread" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Decline" }))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Approve" }))
        .expectExact(
          RespondToRequest.make({
            threadId,
            approvalId: rId,
            decision: "accept",
            reason: Option.none(),
            answers: Option.none(),
            launch: Option.none(),
          })
        )
        .resolve(
          RespondToRequest,
          RequestCardMessage.SucceededRespondToRequest({ approvalId: rId })
        );
      assert.lengthOf(s.pending, 0);
    });
  });
});
