import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  isContextOverflow,
  isRetryableAssistantError,
  normalizeContext,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Ref } from "effect";

import { Claude } from "../bridge/Claude.ts";
import { ClaudeAccount } from "../bridge/ClaudeAccount.ts";
import { heldOf, instructionState } from "../bridge/ClaudeInstructions.ts";
import { claudeModels, DEFAULT_LONG_CONTEXT } from "../bridge/ClaudeModels.ts";
import { ClaudeOneShot } from "../bridge/ClaudeOneShot.ts";
import type { PromptBlock, SeedBudget } from "../bridge/ClaudePrompt.ts";
import {
  blocksText,
  budgetedSeed,
  SEED_BUDGET,
  SEED_CHARS_PER_TOKEN,
} from "../bridge/ClaudePrompt.ts";
import type { FakeScript } from "../bridge/ClaudeSdk.ts";
import { ClaudeSdk, ClaudeSdkScripts } from "../bridge/ClaudeSdk.ts";
import { ClaudeSlots } from "../bridge/ClaudeSlots.ts";
import { historyDigest, stampMessage } from "../bridge/ClaudeStamp.ts";
import { emptyUsage } from "../bridge/ClaudeTokens.ts";
import type { ConversationMessage } from "../bridge/ClaudeTranscript.ts";
import {
  TEST_CATALOG,
  initEvent,
  SCRIPT_SESSION,
  textTurn,
} from "./ClaudeScriptKit.ts";

const CWD = "/nonexistent/work/project";

const CLI_MODEL = "claude-sonnet-5-5[1m]";

const model = Option.getOrThrow(
  Option.fromNullishOr(
    claudeModels(TEST_CATALOG, DEFAULT_LONG_CONTEXT).find(
      (m) => m.id === "claude-sonnet-5-5"
    )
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

const tight = (tokens: number): SeedBudget => ({
  historyTokens: tokens,
  turnLimitTokens: tokens,
});

const attachment = (name: string, body: string) =>
  `<attachment name="${name}" type="text/plain" path="/data/attachments/${name}/text">\n${body}\n</attachment>`;

const historyOf = (text: string): string =>
  text.slice(0, text.indexOf("</conversation-history>"));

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

        const blocks = yield* budgetedSeed(messages, tight(2000));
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
          historyOf(text).length <= budgetChars(2000),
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

        const blocks = yield* budgetedSeed(messages, SEED_BUDGET);
        const text = blocksText(blocks);

        expect([
          text.includes("LOGSTART"),
          text.includes("[tool call read id=toolu_1]"),
          text.includes("The log is long"),
          closingLine(text),
          historyOf(text).length <= budgetChars(SEED_BUDGET.historyTokens),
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

      const blocks = yield* budgetedSeed(messages, SEED_BUDGET);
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

  it.effect("refuses a newest message larger than the turn limit", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        budgetedSeed(
          [user("hi"), said("hello"), user("x".repeat(budgetChars(1000)))],
          tight(1000)
        )
      );

      expect([
        error._tag,
        error.turnLimitTokens,
        error.turnTokens,
      ]).toStrictEqual(["SeedOverBudget", 1000, 1001]);
    })
  );

  it.effect(
    "sends the message after a refused one, leaving the refused one out",
    () =>
      Effect.gen(function* () {
        const blocks = yield* budgetedSeed(
          [
            user("hi"),
            said("hello"),
            user(`BIG ${"x".repeat(budgetChars(1000))}`),
            user("short follow-up"),
          ],
          tight(1000)
        );
        const text = blocksText(blocks);

        expect([
          text.includes("BIG"),
          text.includes("[assistant]\nhello"),
          text.endsWith("</conversation-history>\nshort follow-up"),
          closingLine(text),
        ]).toStrictEqual([
          false,
          true,
          true,
          "[Left out to fit the handoff budget, counting this history's messages from 1: message 3 (user).]",
        ]);
      })
  );

  it.effect(
    "sends a turn larger than the history budget whole, beside its history",
    () =>
      Effect.gen(function* () {
        const blocks = yield* budgetedSeed(
          [
            user("ORIGINAL: compare the two files"),
            said("Send them."),
            {
              role: "user",
              content: [
                { type: "text", text: "here they are" },
                {
                  type: "text",
                  text: attachment("a", `ABODY ${"a".repeat(39_900)}`),
                },
                {
                  type: "text",
                  text: attachment("b", `BBODY ${"b".repeat(39_900)}`),
                },
              ],
              timestamp: 4,
            },
          ],
          SEED_BUDGET
        );
        const text = blocksText(blocks);

        expect([
          text.includes("ORIGINAL: compare the two files"),
          text.includes("[assistant]\nSend them."),
          text.includes(`ABODY ${"a".repeat(39_900)}`),
          text.includes(`BBODY ${"b".repeat(39_900)}`),
          closingLine(text),
        ]).toStrictEqual([true, true, true, true, ""]);
      })
  );

  it.effect(
    "keeps the tool result the session waits for ahead of older messages",
    () =>
      Effect.gen(function* () {
        const turns = Array.from({ length: 80 }, (_, at) => [
          user(`ask ${at + 1} ${"q".repeat(900)}`),
          said(`answer ${at + 1} ${"a".repeat(900)}`),
        ]).flat();

        const messages = [
          user("ORIGINAL: fix the build"),
          ...turns,
          user("read the config"),
          assistant(
            [
              {
                type: "toolCall",
                id: "toolu_9",
                name: "read",
                arguments: { path: "config.json" },
              },
            ],
            "toolUse"
          ),
          toolResult("toolu_9", `RESULT9 ${"r".repeat(1500)}`),
        ];

        const blocks = yield* budgetedSeed(messages, tight(2000));
        const text = blocksText(blocks);

        expect([
          text.includes("ORIGINAL: fix the build"),
          text.includes("[tool call read id=toolu_9]"),
          text.includes("RESULT9"),
          closingLine(text).includes("tool result"),
          text.endsWith("</conversation-history>"),
          historyOf(text).length <= budgetChars(2000),
        ]).toStrictEqual([true, true, true, false, true, true]);
      })
  );

  it.effect("passes a tool result shaped like an attachment through", () =>
    Effect.gen(function* () {
      const blocks = yield* budgetedSeed(
        [
          user("show me the stored message"),
          assistant(
            [
              {
                type: "toolCall",
                id: "toolu_2",
                name: "read",
                arguments: { path: "message.txt" },
              },
            ],
            "toolUse"
          ),
          toolResult(
            "toolu_2",
            '<attachment name="notes.txt" type="text/plain" path="/p/notes">\nSTORED BODY\n</attachment>'
          ),
          said("That is the stored message."),
          user("now"),
        ],
        SEED_BUDGET
      );

      expect(blocksText(blocks)).toContain("STORED BODY");
    })
  );

  it.effect(
    "words a refusal so pi neither retries it nor treats it as an overflow",
    () =>
      Effect.gen(function* () {
        const verdicts = yield* Effect.forEach(
          Array.from({ length: 140 }, (_, at) => 16_400 + at),
          (tokens) =>
            Effect.gen(function* () {
              const error = yield* Effect.flip(
                budgetedSeed(
                  [user("hi"), said("hello"), user("x".repeat(tokens * 4 - 1))],
                  tight(16_000)
                )
              );

              const reply: AssistantMessage = {
                ...assistant([], "error"),
                errorMessage: error.message,
              };

              return [
                error.turnTokens,
                isRetryableAssistantError(reply),
                isContextOverflow(reply),
              ] as const;
            })
        );

        expect(
          verdicts.filter(([, retryable, overflow]) => retryable || overflow)
        ).toStrictEqual([]);
      })
  );

  it.effect("sends the current turn alone when there is no history", () =>
    Effect.gen(function* () {
      const blocks = yield* budgetedSeed([user("now")], tight(10));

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

const answers =
  (prompts: Array<string>): FakeScript =>
  (io) =>
    Effect.gen(function* () {
      const prompt = yield* io.nextPrompt;

      prompts.push(
        Option.match(prompt, {
          onNone: () => "",
          onSome: (message) => blocksText(message.blocks),
        })
      );
      yield* io.emit(
        initEvent(SCRIPT_SESSION),
        ...textTurn("m1", "u9", "fresh")
      );

      return yield* Effect.never;
    });

const hello = stamped(
  [user("hi")],
  assistant([{ type: "text", text: "hello" }]),
  "u0"
);

const oversized = user(
  `BIG ${"y".repeat(budgetChars(SEED_BUDGET.turnLimitTokens))}`
);

describe("a fresh session seeded from the thread's history", () => {
  it.effect(
    "refuses a message larger than the turn limit before any child starts",
    () =>
      Effect.gen(function* () {
        const fake = yield* ClaudeSdkScripts;

        const reply = yield* call([
          system,
          user("hi, edited"),
          hello,
          oversized,
        ]);

        expect([
          reply.stopReason,
          reply.errorMessage?.startsWith(
            "Claude bridge did not start a fresh Claude Code session"
          ),
          (yield* Ref.get(fake.runs)).length,
        ]).toStrictEqual(["error", true, 0]);
      }).pipe(Effect.provide(bridge([answers([])])))
  );

  it.effect(
    "starts a child for the next message after a refusal, leaving the refused message out",
    () => {
      const prompts: Array<string> = [];

      return Effect.gen(function* () {
        const fake = yield* ClaudeSdkScripts;

        const refused = yield* call([
          system,
          user("hi, edited"),
          hello,
          oversized,
        ]);

        const reply = yield* call([
          system,
          user("hi, edited"),
          hello,
          oversized,
          user("short follow-up"),
        ]);

        expect([
          refused.stopReason,
          reply.stopReason,
          (yield* Ref.get(fake.runs)).length,
          prompts.map((prompt) => [
            prompt.includes("BIG"),
            prompt.endsWith("</conversation-history>\nshort follow-up"),
            closingLine(prompt),
          ]),
        ]).toStrictEqual([
          "error",
          "stop",
          1,
          [
            [
              false,
              true,
              "[Left out to fit the handoff budget, counting this history's messages from 1: message 3 (user).]",
            ],
          ],
        ]);
      }).pipe(Effect.provide(bridge([answers(prompts)])));
    }
  );
});
