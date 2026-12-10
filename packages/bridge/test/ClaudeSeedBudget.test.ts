import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Ref } from "effect";

import { Claude } from "../src/Claude.ts";
import { ClaudeAccount } from "../src/ClaudeAccount.ts";
import { heldOf, instructionState } from "../src/ClaudeInstructions.ts";
import { claudeModels, DEFAULT_LONG_CONTEXT } from "../src/ClaudeModels.ts";
import { ClaudeOneShot } from "../src/ClaudeOneShot.ts";
import type { PromptBlock } from "../src/ClaudePrompt.ts";
import {
  blocksText,
  budgetedSeed,
  SEED_BUDGET_TOKENS,
  SEED_CHARS_PER_TOKEN,
} from "../src/ClaudePrompt.ts";
import type { FakeScript } from "../src/ClaudeSdk.ts";
import { ClaudeSdk, ClaudeSdkScripts } from "../src/ClaudeSdk.ts";
import { ClaudeSlots } from "../src/ClaudeSlots.ts";
import { historyDigest, stampMessage } from "../src/ClaudeStamp.ts";
import { emptyUsage } from "../src/ClaudeTokens.ts";
import type { ConversationMessage } from "../src/ClaudeTranscript.ts";
import { initEvent, SCRIPT_SESSION, textTurn } from "./ClaudeScriptKit.ts";

const CWD = "/nonexistent/work/project";

const CLI_MODEL = "claude-sonnet-5-5[1m]";

const model = Option.getOrThrow(
  Option.fromNullishOr(
    claudeModels(DEFAULT_LONG_CONTEXT).find((m) => m.id === "claude-sonnet-5-5")
  )
);

const user = (text: string): ConversationMessage => ({
  role: "user",
  content: text,
  timestamp: 2,
});

const assistant = (
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop"
): AssistantMessage => ({
  role: "assistant",
  content,
  api: "claude-bridge",
  provider: "claude-bridge",
  model: "claude-sonnet-5-5",
  usage: emptyUsage(),
  stopReason,
  timestamp: 3,
});

const said = (text: string): AssistantMessage =>
  assistant([{ type: "text", text }]);

const toolResult = (toolCallId: string, text: string): ConversationMessage => ({
  role: "toolResult",
  toolCallId,
  toolName: "read",
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 3,
});

const now: ReadonlyArray<PromptBlock> = [{ type: "text", text: "now" }];

const budgetChars = (tokens: number) => tokens * SEED_CHARS_PER_TOKEN;

const closingLine = (text: string): string =>
  text
    .split("\n")
    .find((line) => line.startsWith("[Left out to fit the handoff budget")) ??
  "";

describe(budgetedSeed, () => {
  it.effect(
    "fits a long history in the budget, keeping the first request and the newest turns in order",
    () =>
      Effect.gen(function* () {
        const turns = Array.from({ length: 30 }, (_, at) => [
          user(`ask ${at + 1} ${"q".repeat(900)}`),
          said(`answer ${at + 1} ${"a".repeat(900)}`),
        ]).flat();

        const messages = [
          user("ORIGINAL: build the parser"),
          said("Starting."),
          ...turns,
          user("now"),
        ];

        const blocks = yield* budgetedSeed(messages, now, 2000);
        const text = blocksText(blocks);

        const kept = [
          "ORIGINAL: build the parser",
          "answer 28 ",
          "ask 29 ",
          "answer 29 ",
          "ask 30 ",
          "answer 30 ",
        ].map((marker) => text.indexOf(marker));

        expect([
          text.length <= budgetChars(2000),
          kept.every((at) => at >= 0),
          kept.toSorted((a, b) => a - b),
          text.includes("ask 1 "),
          text.endsWith("</conversation-history>\nnow"),
          text.includes("[assistant]\nStarting."),
          closingLine(text),
        ]).toStrictEqual([
          true,
          true,
          kept,
          false,
          true,
          true,
          "[Left out to fit the handoff budget, counting this history's messages from 1: messages 3 to 54 (26 user, 26 assistant).]",
        ]);
      })
  );

  it.effect(
    "omits an oversized tool result whole and names it in the closing line",
    () =>
      Effect.gen(function* () {
        const messages = [
          user("read the log"),
          assistant(
            [
              {
                type: "toolCall",
                id: "toolu_1",
                name: "read",
                arguments: { path: "log.txt" },
              },
            ],
            "toolUse"
          ),
          toolResult("toolu_1", `LOGSTART ${"z".repeat(200_000)}`),
          said("The log is long; the error is near the end."),
          user("now"),
        ];

        const blocks = yield* budgetedSeed(messages, now, SEED_BUDGET_TOKENS);
        const text = blocksText(blocks);

        expect([
          text.includes("LOGSTART"),
          text.includes("[tool call read id=toolu_1]"),
          text.includes("The log is long"),
          closingLine(text),
          text.length <= budgetChars(SEED_BUDGET_TOKENS),
        ]).toStrictEqual([
          false,
          true,
          true,
          "[Left out to fit the handoff budget, counting this history's messages from 1: message 3 (tool result).]",
          true,
        ]);
      })
  );

  it.effect("copies no reasoning, image bytes or attachment text", () =>
    Effect.gen(function* () {
      const messages: ReadonlyArray<ConversationMessage> = [
        {
          role: "user",
          content: [
            { type: "text", text: "look at these" },
            {
              type: "image",
              mimeType: "image/png",
              data: "PNGBYTES".repeat(50),
            },
            {
              type: "text",
              text: '<attachment name="spec.pdf" type="application/pdf" path="/data/attachments/a1/text">\nSECRET SPEC BODY\n</attachment>',
            },
          ],
          timestamp: 2,
        },
        assistant([
          { type: "thinking", thinking: "PRIVATE REASONING" },
          { type: "text", text: "I looked." },
        ]),
        user("now"),
      ];

      const blocks = yield* budgetedSeed(messages, now, SEED_BUDGET_TOKENS);
      const text = blocksText(blocks);

      expect([
        blocks.some((block) => block.type === "image"),
        text.includes("PNGBYTES"),
        text.includes("PRIVATE REASONING"),
        text.includes("SECRET SPEC BODY"),
        text.includes("[An image of type image/png was left out.]"),
        text.includes('path="/data/attachments/a1/text"'),
        text.includes("[assistant]\n[Reasoning left out.]\nI looked."),
      ]).toStrictEqual([false, false, false, false, true, true, true]);
    })
  );

  it.effect("refuses a current turn larger than the budget", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        budgetedSeed(
          [user("hi"), said("hello"), user("x".repeat(budgetChars(1000)))],
          [{ type: "text", text: "x".repeat(budgetChars(1000)) }],
          1000
        )
      );

      expect([error._tag, error.budgetTokens, error.turnTokens]).toStrictEqual([
        "SeedOverBudget",
        1000,
        1001,
      ]);
    })
  );

  it.effect("sends the current turn alone when there is no history", () =>
    Effect.gen(function* () {
      const blocks = yield* budgetedSeed([user("now")], now, 10);

      expect(blocks).toStrictEqual(now);
    })
  );
});

const system: Message = {
  role: "system",
  content: "You are in a test.",
  sections: { cairn: "<cairn>test</cairn>" },
  timestamp: 1,
};

const stamped = (
  prior: ReadonlyArray<Message>,
  reply: AssistantMessage,
  ccUuid: string
): AssistantMessage => {
  stampMessage(
    reply,
    {
      ccSessionId: SCRIPT_SESSION,
      ccUuid,
      piSessionId: "conv-1",
      historyDigest: historyDigest([...prior, reply]),
      held: heldOf(instructionState([system])),
      cliModel: CLI_MODEL,
      cwd: CWD,
    },
    0
  );

  return reply;
};

const bridge = (scripts: ReadonlyArray<FakeScript>) =>
  Claude.layerNoDeps.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ClaudeSdk.layerTest,
        ClaudeSlots.layer,
        ClaudeAccount.layer,
        ClaudeOneShot.layer
      )
    ),
    Layer.provideMerge(
      Layer.effect(ClaudeSdkScripts, ClaudeSdkScripts.make(scripts))
    )
  );

const call = (messages: ReadonlyArray<Message>) =>
  Effect.gen(function* () {
    const claude = yield* Claude;

    yield* claude.noteConversation("conv-1", {
      cwd: CWD,
      threadId: Option.some("thread-conv-1"),
    });

    const stream = claude.provider.streamSimple(
      model,
      normalizeContext({ messages: [...messages] }),
      { sessionId: "conv-1" }
    );

    return yield* Effect.promise(async () => await stream.result());
  });

const answers: FakeScript = (io) =>
  Effect.gen(function* () {
    yield* io.nextPrompt;
    yield* io.emit(initEvent(SCRIPT_SESSION), ...textTurn("m1", "u9", "fresh"));

    return yield* Effect.never;
  });

describe("a fresh session seeded from the thread's history", () => {
  it.effect(
    "refuses a turn larger than the handoff budget before any child starts",
    () =>
      Effect.gen(function* () {
        const fake = yield* ClaudeSdkScripts;

        const hello = stamped(
          [user("hi")],
          assistant([{ type: "text", text: "hello" }]),
          "u0"
        );

        const reply = yield* call([
          system,
          user("hi, edited"),
          hello,
          user("y".repeat(budgetChars(SEED_BUDGET_TOKENS) + 1)),
        ]);

        expect([
          reply.stopReason,
          reply.errorMessage?.startsWith(
            "Claude bridge did not start a fresh Claude Code session"
          ),
          (yield* Ref.get(fake.runs)).length,
        ]).toStrictEqual(["error", true, 0]);
      }).pipe(Effect.provide(bridge([answers])))
  );
});
