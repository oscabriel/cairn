// Scene tests for the brief card's Go (plan wave 6, 6B; ADR 0043): the model a brief names is
// checked with `models.check` as it shows, Go waits for the answer and is blocked with a plain
// reason while the model is not ready; a brief that names no model runs on its parent's model and
// is neither checked nor held; Check again asks again
// and an earlier answer does nothing; the connection coming back (a brain restart) asks again; a check that could not be made
// holds nothing; Send back needs notes and answers `revise` with them; Run on 1 first is a launch's
// only and answers `accept_sample`; and the notes typed on a brief settled elsewhere are kept.

import { ApprovalId } from "@cairn/protocol/Ids";
import type { ModelCheck } from "@cairn/protocol/ModelSpecs";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Schema } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  asked,
  cardLines,
  cardScene,
  contextFor as context,
  expectContains,
  expectDisabled,
  expectLacks,
  resolvedCheck,
  run,
  step,
  threadId,
  unreadyCheck,
} from "./CardFixtures.ts";
import { CheckModels, RespondToRequest } from "./Command.ts";
import { RequestCardMessage as Message } from "./Message.ts";
import { initialRequestCardModel as initial } from "./Model.ts";
import type { RequestCardModel as Model } from "./Model.ts";
import { inform } from "./Update.ts";

type Json = Schema.Json;

const budget = {
  maxListMicros: null,
  maxTokens: 200_000,
  maxTurns: null,
  maxMinutes: null,
  planGuard: null,
  warnAt: 0.8,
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

const briefPayload = (model: string | null) => ({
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
  model,
  thinking: null,
  mode: "full-access",
  mayCommit: false,
  budget,
  resultSchema: null,
  wake: "answer",
  decisions: [],
});

const brief = (model: string | null, id = "b-1"): Json =>
  record({ id, payload: briefPayload(model) });

const launch = (count: number): Json =>
  record({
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
      nodes: { count, unbounded: false },
      estimate: null,
      envelope: {
        scriptHash: "hash-1",
        maxNodes: Math.max(count, 1),
        maxConcurrent: 2,
        models: [
          { spec: "faux/scripted:medium", readonly: true, arms: "host" },
        ],
        modes: ["full-access"],
        writes: [],
        budget,
      },
    },
  });

const doc = (...records: ReadonlyArray<Json>): Json => ({
  items: Object.fromEntries(
    records.map((found, index) => [`r${index}`, found])
  ),
});

const faux = { provider: "faux", modelId: "scripted" };

/** A model a brief names. */
const LUNA = "opencode-go/gpt-6-luna:high";

/** A model the catalog does not list. */
const NOPE = "opencode-go/nope";

const resolved = (spec: string) => resolvedCheck(spec, faux, "medium");

const unready = (spec: string) => unreadyCheck(spec, "unknown_model");

const bId = ApprovalId.make("b-1");

const wId = ApprovalId.make("w-1");

/** A workflow node's own brief, naming `spec`. */
const nodeBrief = (spec: string): Json =>
  record({ id: "n-1", tool: "agent", payload: briefPayload(spec) });

/** The card showing `approvals`, its first model check answered with `checks`. */
const checked = (
  approvals: Json,
  approvalId: ApprovalId,
  checks: ReadonlyArray<ModelCheck>
): Model =>
  step(
    inform(initial, context(approvals)).model,
    Message.SucceededCheckModels({ approvalId, generation: 1, checks })
  ).model;

const goButton = HtmlLocator.role("button", { name: "Go" });

const sendBack = HtmlLocator.role("button", { name: "Send back" });

const runOnOne = HtmlLocator.role("button", { name: "Run on 1 first" });

const goBlocked = Locator.testId("request-card-go-blocked");

const notesField = HtmlLocator.label("What should change?");

describe("the brief card", () => {
  it("checks the brief's model as it shows, holds Go until it resolves, then goes once", () => {
    const shown = inform(initial, context(doc(brief(LUNA))));

    assert.deepStrictEqual(
      asked(shown.commands),
      asked([
        CheckModels.make({ approvalId: bId, generation: 1, specs: [LUNA] }),
      ])
    );

    cardScene(shown.model, (s) => {
      expectDisabled(s, goButton);
      expectContains(s, cardLines, "Runs onChecking the models…");
    });

    const answered = step(
      shown.model,
      Message.SucceededCheckModels({
        approvalId: bId,
        generation: 1,
        checks: resolved(LUNA),
      })
    ).model;

    cardScene(answered, (s) => {
      expectDisabled(s, goButton, false);
      expectContains(s, cardLines, "Runs onfaux/scripted at medium");
      s.expect(goBlocked)
        .toBeAbsent()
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
          Message.SucceededRespondToRequest({ approvalId: bId })
        )
        .expectNone();
    });
  });

  it("blocks Go on a model that is not ready with a plain reason and Check again", () => {
    const blocked = checked(doc(brief(NOPE)), bId, unready(NOPE));

    cardScene(blocked, (s) => {
      expectDisabled(s, goButton);
      expectContains(
        s,
        goBlocked,
        "Go is blocked: opencode-go/nope is not ready, as it is not in the model catalog."
      );
      expectDisabled(s, sendBack, false);
      expectDisabled(s, HtmlLocator.role("button", { name: "Decline" }), false);
      s.click(HtmlLocator.role("button", { name: "Check again" })).expectExact(
        CheckModels.make({ approvalId: bId, generation: 2, specs: [NOPE] })
      );
      // Still held while the second check is out.
      expectDisabled(s, goButton);
      s.resolve(
        CheckModels,
        Message.SucceededCheckModels({
          approvalId: bId,
          generation: 2,
          checks: resolved(NOPE),
        })
      );
      expectDisabled(s, goButton, false);
      s.expect(goBlocked).toBeAbsent();
    });

    // Go is refused by the update too, not only drawn disabled.
    const clicked = step(
      blocked,
      Message.ClickedAccept({ approvalId: bId, decision: "accept" })
    );

    assert.lengthOf(clicked.commands, 0);
    assert.isTrue(Option.isNone(clicked.model.sending));
  });

  it("takes only the answer to the check still out", () => {
    const shown = inform(initial, context(doc(brief(NOPE)))).model;

    // The first check's answer arrives after the second was asked: it does nothing.
    const stale = run(
      shown,
      Message.ClickedCheckModels({ approvalId: bId }),
      Message.SucceededCheckModels({
        approvalId: bId,
        generation: 1,
        checks: resolved(NOPE),
      })
    ).model;

    assert.strictEqual(stale.modelChecks[bId]?._tag, "Checking");

    const fresh = step(
      stale,
      Message.SucceededCheckModels({
        approvalId: bId,
        generation: 2,
        checks: unready(NOPE),
      })
    ).model;

    assert.strictEqual(fresh.modelChecks[bId]?._tag, "Checked");
  });

  it("asks again when the connection comes back, and not before", () => {
    const approvals = doc(brief(LUNA));
    const first = checked(approvals, bId, resolved(LUNA));

    const dropped = inform(first, context(approvals, false));

    assert.lengthOf(dropped.commands, 0);

    const back = inform(dropped.model, context(approvals, true));

    assert.deepStrictEqual(
      asked(back.commands),
      asked([
        CheckModels.make({ approvalId: bId, generation: 2, specs: [LUNA] }),
      ])
    );

    // Shown with no client: asked once there is one.
    const offline = inform(initial, context(approvals, false));

    assert.lengthOf(offline.commands, 0);
    assert.lengthOf(
      inform(offline.model, context(approvals, true)).commands,
      1
    );
  });

  it("holds nothing when the check could not be made, and never waits on a brief with no model", () => {
    const failed = step(
      inform(initial, context(doc(brief(LUNA)))).model,
      Message.FailedCheckModels({
        approvalId: bId,
        generation: 1,
        message: "Cairn is reconnecting.",
      })
    ).model;

    cardScene(failed, (s) => {
      expectDisabled(s, goButton, false);
      expectContains(
        s,
        cardLines,
        "Not checked: Cairn is reconnecting. Go checks it again."
      );
    });

    // No model named: the parent's model.
    const parentModel = inform(initial, context(doc(brief(null))));

    assert.lengthOf(parentModel.commands, 0);

    cardScene(parentModel.model, (s) => {
      expectDisabled(s, goButton, false);
      expectLacks(s, cardLines, "Runs on");
      expectContains(s, cardLines, "WhoThe parent's model");
    });
  });

  it("sends a launch back with notes for its model, which runs nothing", () => {
    const shown = checked(
      doc(launch(5)),
      wId,
      resolved("faux/scripted:medium")
    );

    // Send back opens the notes field on the launch, as on a subagent's brief.
    assert.isTrue(
      Option.contains(
        step(shown, Message.ClickedSendBack({ approvalId: wId })).model
          .sendingBack,
        wId
      )
    );

    cardScene(shown, (s) => {
      s.click(sendBack)
        .expect(runOnOne)
        .toBeAbsent()
        .type(notesField, "two nodes, not five")
        .click(sendBack)
        .expectExact(
          RespondToRequest.make({
            threadId,
            approvalId: wId,
            decision: "revise",
            reason: Option.some("two nodes, not five"),
            answers: Option.none(),
            launch: Option.none(),
          })
        )
        .resolve(
          RespondToRequest,
          Message.SucceededRespondToRequest({ approvalId: wId })
        );
    });
  });

  it("checks a node's own brief, and blocks Go on a model that is not ready", () => {
    const nId = ApprovalId.make("n-1");

    const shown = inform(initial, context(doc(nodeBrief(NOPE))));

    assert.deepStrictEqual(
      asked(shown.commands),
      asked([
        CheckModels.make({ approvalId: nId, generation: 1, specs: [NOPE] }),
      ])
    );

    cardScene(checked(doc(nodeBrief(NOPE)), nId, unready(NOPE)), (s) => {
      s.expect(goBlocked).toExist();
      expectDisabled(s, goButton);
    });
  });

  it("sends a brief back with the notes typed, and not without them", () => {
    cardScene(checked(doc(brief(LUNA)), bId, resolved(LUNA)), (s) => {
      s.click(sendBack).expect(goButton).toBeAbsent();
      expectDisabled(s, sendBack);
      s.type(notesField, "  only src/next  ")
        .click(sendBack)
        .expectExact(
          RespondToRequest.make({
            threadId,
            approvalId: bId,
            decision: "revise",
            reason: Option.some("only src/next"),
            answers: Option.none(),
            launch: Option.none(),
          })
        )
        .resolve(
          RespondToRequest,
          Message.SucceededRespondToRequest({ approvalId: bId })
        )
        .expect(Locator.testId("request-card"))
        .toBeAbsent();
    });

    // Blank notes are refused by the update too, as the brain refuses them.
    const blank = run(
      checked(doc(brief(LUNA)), bId, resolved(LUNA)),
      Message.ClickedSendBack({ approvalId: bId }),
      Message.ChangedNotes({ approvalId: bId, value: "   " }),
      Message.ClickedConfirmSendBack({ approvalId: bId })
    );

    assert.lengthOf(blank.commands, 0);
    assert.isTrue(Option.isSome(blank.model.failure));
  });

  it("offers Run on 1 first on a launch of more than one node, and Send back", () => {
    const launched = inform(initial, context(doc(launch(5))));

    assert.deepStrictEqual(
      asked(launched.commands),
      asked([
        CheckModels.make({
          approvalId: wId,
          generation: 1,
          specs: ["faux/scripted:medium"],
        }),
      ])
    );

    const answered = step(
      launched.model,
      Message.SucceededCheckModels({
        approvalId: wId,
        generation: 1,
        checks: resolved("faux/scripted:medium"),
      })
    ).model;

    cardScene(answered, (s) => {
      s.expect(sendBack).toExist();
      // The numbers first, an unknown cost never read as zero, then what each node runs as.
      expectContains(s, cardLines, "No estimate yet: cost unknown");
      expectLacks(s, cardLines, "$0.00");
      expectContains(
        s,
        Locator.inside(
          Locator.testId("request-card"),
          Locator.testId("request-card-call-site")
        ),
        "faux/scripted at medium · reads only · depends on the data"
      );
      s.click(runOnOne).expectExact(
        RespondToRequest.make({
          threadId,
          approvalId: wId,
          decision: "accept_sample",
          reason: Option.none(),
          answers: Option.none(),
          launch: Option.none(),
        })
      );
      // One answer in flight: Go waits for it.
      expectDisabled(s, goButton);
      s.resolve(
        RespondToRequest,
        Message.SucceededRespondToRequest({ approvalId: wId })
      );
    });

    // One node: Run on 1 first is Go, so it is not offered, and the update refuses it.
    const single = checked(
      doc(launch(1)),
      wId,
      resolved("faux/scripted:medium")
    );

    cardScene(single, (s) => {
      s.expect(runOnOne).toBeAbsent();
    });

    assert.lengthOf(
      step(
        single,
        Message.ClickedAccept({ approvalId: wId, decision: "accept_sample" })
      ).commands,
      0
    );

    // A subagent's brief takes no Run on 1 first either.
    assert.lengthOf(
      step(
        checked(doc(brief(LUNA)), bId, resolved(LUNA)),
        Message.ClickedAccept({ approvalId: bId, decision: "accept_sample" })
      ).commands,
      0
    );
  });

  it("keeps the notes typed on a brief settled elsewhere", () => {
    const approvals = doc(brief(LUNA));

    const typed = run(
      checked(approvals, bId, resolved(LUNA)),
      Message.ClickedSendBack({ approvalId: bId }),
      Message.ChangedNotes({ approvalId: bId, value: "narrower please" })
    ).model;

    const settled = inform(
      typed,
      context(
        doc(
          record({
            payload: briefPayload(LUNA),
            status: "accepted",
            answeredAt: 2000,
            decidedBy: { kind: "user" },
            answer: {
              decision: "accept",
              answers: null,
              note: null,
              launch: null,
            },
          })
        )
      )
    ).model;

    assert.isTrue(Option.isNone(settled.sendingBack));
    assert.deepStrictEqual(
      Option.map(settled.closed, (closed) => closed.typed),
      Option.some("narrower please")
    );
  });
});
