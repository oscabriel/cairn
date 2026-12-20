import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { ModelSpec, Title } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import {
  levelRefusedText,
  MODELS_PER_PROVIDER,
  modelsText,
  threadLinkOf,
} from "../src/tools/ModelsListing.ts";
import {
  inspectionText,
  listText,
  sendText,
  spawnText,
  stopText,
} from "../src/tools/SubagentTools.ts";
import type {
  ModelChoice,
  ModelListing,
  SubagentSummary,
} from "../src/tools/SubagentTools.ts";

const CHILD = ThreadId.make("subagent-0000000000a0000000000b");

const choice = (
  spec: string,
  overrides: Partial<ModelChoice> = {}
): ModelChoice => ({
  spec: ModelSpec.make(spec),
  label: Option.none(),
  thinkingLevels: [],
  favorite: false,
  peer: Option.none(),
  ...overrides,
});

const listingOf = (
  models: ReadonlyArray<ModelChoice>,
  overrides: Partial<ModelListing> = {}
): ModelListing => ({
  models,
  currentModel: Option.none(),
  lastUsedModel: Option.none(),
  unavailable: [],
  ...overrides,
});

const GO = listingOf([
  choice("opencode-go/gpt-6-luna", { label: Option.some("Go plan") }),
  choice("opencode-go/gpt-6-sol", { label: Option.some("Go plan") }),
  choice("openai-compatible/qwen-coder", {
    label: Option.some("Café lab"),
  }),
  choice("openai-compatible/luna-small", {
    label: Option.some("Desk box"),
  }),
]);

const specLines = (text: string): ReadonlyArray<string> =>
  text
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).split(" ")[0] ?? "");

const filtered = (listing: ModelListing, query: string) =>
  modelsText(listing, Option.some(query));

const numbered = (count: number, from = 1): ReadonlyArray<string> =>
  Array.from(
    { length: count },
    (_, index) =>
      `openai-compatible/model-${String(index + from).padStart(2, "0")}`
  );

describe("the models listing's query", () => {
  it("needs every word of a query, each in the spec, label or provider", () => {
    const shown = filtered(GO, "go luna");

    assert.deepStrictEqual(specLines(shown.text), ["opencode-go/gpt-6-luna"]);
    assert.strictEqual(shown.count, 1);
    assert.deepStrictEqual(specLines(filtered(GO, "  LUNA   desk ").text), [
      "openai-compatible/luna-small",
    ]);
    assert.strictEqual(filtered(GO, "luna nowhere").count, 0);
  });

  it("ignores accents on either side", () => {
    assert.deepStrictEqual(specLines(filtered(GO, "cafe").text), [
      "openai-compatible/qwen-coder",
    ]);
    assert.deepStrictEqual(specLines(filtered(GO, "Gó sól").text), [
      "opencode-go/gpt-6-sol",
    ]);
  });

  it("matches a model on a linked brain by the brain's id", () => {
    const listing = listingOf([
      choice("anthropic/big-model", {
        peer: Option.some(BrainId.make("brain-cellar")),
      }),
      choice("openai-compatible/small"),
    ]);

    assert.deepStrictEqual(specLines(filtered(listing, "cellar big").text), [
      "anthropic/big-model",
    ]);
  });
});

describe("the models listing's cap", () => {
  it("lists eight a provider, keeps the pinned ones and counts the rest", () => {
    const listing = listingOf(
      [
        ...numbered(12).map((spec) =>
          choice(spec, { favorite: spec.endsWith("-10") })
        ),
        choice("opencode-go/gpt-6-luna"),
      ],
      {
        currentModel: Option.some(
          ModelSpec.make("openai-compatible/model-11:high")
        ),
        lastUsedModel: Option.some(
          ModelSpec.make("openai-compatible/model-12")
        ),
      }
    );
    const shown = modelsText(listing, Option.none());

    assert.strictEqual(MODELS_PER_PROVIDER, 8);
    assert.deepStrictEqual(specLines(shown.text), [
      ...numbered(8),
      ...numbered(3, 10),
      "opencode-go/gpt-6-luna",
    ]);
    assert.strictEqual(shown.count, 13);
    assert.include(
      shown.text,
      "\n1 more; pass a filter to find a model by its name or provider."
    );
  });

  it("caps what a filter matches too", () => {
    const listing = listingOf(numbered(11).map((spec) => choice(spec)));
    const shown = filtered(listing, "model");

    assert.deepStrictEqual(specLines(shown.text), numbered(8));
    assert.include(
      shown.text,
      "\n3 more match; add a word to the filter to narrow it."
    );
  });

  it("says nothing of a cap it did not reach", () => {
    assert.notInclude(modelsText(GO, Option.none()).text, "more");
  });
});

describe("the models listing's unavailable providers", () => {
  it("names each provider that cannot run a subagent now and why", () => {
    const listing = listingOf([choice("openai-compatible/small")], {
      unavailable: [
        {
          provider: "anthropic",
          label: Title.make("Work key"),
          reason: "failing",
          resetsAt: Option.none(),
        },
        {
          provider: "opencode-go",
          label: Title.make("Go plan"),
          reason: "limited",
          resetsAt: Option.some(DateTime.makeUnsafe("2026-12-10T14:30:00Z")),
        },
        {
          provider: "openrouter",
          label: Title.make("Router"),
          reason: "no_credential",
          resetsAt: Option.none(),
        },
        {
          provider: "google",
          label: Title.make("Gemini"),
          reason: "not_connected",
          resetsAt: Option.none(),
        },
      ],
    });
    const notAvailable = [
      "Not available now; a subagent cannot run on these providers, for the reason given:",
      "- Work key (anthropic): its last check failed.",
      "- Go plan (opencode-go): its plan's usage window is spent until 2026-12-10 14:30 UTC.",
      "- Router (openrouter): it has no usable credential.",
      "- Gemini (google): disconnected in Settings.",
    ].join("\n");

    assert.include(modelsText(listing, Option.none()).text, notAvailable);
    assert.include(filtered(listing, "nothing-here").text, notAvailable);
    assert.notInclude(modelsText(GO, Option.none()).text, "Not available now");
  });
});

describe("a thinking level the model lacks", () => {
  it("is refused with the levels the model takes", () => {
    assert.strictEqual(
      levelRefusedText(
        ModelSpec.make("openai-compatible/qwen-coder:max"),
        "max",
        ["off", "low", "medium", "high"]
      ),
      'Model openai-compatible/qwen-coder has no thinking level "max"; its levels are off, low, medium, high. No subagent was started. Pass openai-compatible/qwen-coder:<level> with one of those, or openai-compatible/qwen-coder for its default.'
    );
    assert.include(
      levelRefusedText(ModelSpec.make("openai/plain:high"), "high", []),
      "Model openai/plain takes no thinking level"
    );
  });
});

const SUMMARY: SubagentSummary = {
  threadId: CHILD,
  title: Option.some(Title.make("Read the parser")),
  activity: "working",
  stopRequested: false,
  archived: false,
  model: Option.some(ModelSpec.make("faux/faux-1")),
  workspace: {
    _tag: "ProjectCheckout",
    branch: Option.none(),
    path: Option.none(),
  },
  questions: [],
  approvalsWithUser: 0,
  onHand: Option.none(),
};

const LINK = `[Read the parser](cairn-thread://v1/${CHILD})`;

describe("delegation results", () => {
  it("give the link that cites the child in a reply", () => {
    const spawned = spawnText({
      childThreadId: CHILD,
      title: Title.make("Read the parser"),
      model: Option.some(ModelSpec.make("faux/faux-1")),
      workspaceKind: "ProjectCheckout",
      place: Option.none(),
      handTitle: Option.none(),
      mode: "auto",
      status: "starting",
    });
    const sent = sendText({
      childThreadId: CHILD,
      title: Option.some(Title.make("Read the parser")),
      delivery: "queued",
      model: Option.none(),
      freshContext: false,
      onHand: Option.none(),
    });
    const stopped = stopText({
      childThreadId: CHILD,
      title: Option.some(Title.make("Read the parser")),
      alreadyStopped: false,
      alreadyAsked: false,
      onHand: Option.none(),
      hand: Option.none(),
    });

    for (const text of [spawned, sent, stopped]) {
      assert.include(
        text,
        `When you name it in your reply, write ${LINK}, which the user sees as a link to its thread.`
      );
    }
  });

  it("put each child's link in the status list and in one child's status", () => {
    const untitled: SubagentSummary = {
      ...SUMMARY,
      threadId: ThreadId.make("subagent-two"),
      title: Option.none(),
    };

    assert.include(
      listText([SUMMARY, untitled]),
      `\n  Link: ${LINK}\n- subagent-two: working; model faux/faux-1; the project's checkout.\n  Link: [subagent-two](cairn-thread://v1/subagent-two)\n`
    );
    assert.include(
      inspectionText(
        {
          subagent: SUMMARY,
          output: Option.none(),
          result: Option.none(),
          resultMissing: false,
        },
        true
      ),
      `\n  Link: ${LINK}`
    );
  });

  it("keep a title's brackets from breaking the link", () => {
    assert.strictEqual(
      threadLinkOf(CHILD, Option.some("Fix [parser] \\ lexer\nnow")),
      `[Fix \\[parser\\] \\\\ lexer now](cairn-thread://v1/${CHILD})`
    );
  });
});
