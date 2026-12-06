import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import { ConversationView, Entry } from "@cairn/protocol/Thread";
import { Schema } from "effect";

const decodeView = Schema.decodeUnknownSync(ConversationView);

const decodeEntry = Schema.decodeUnknownSync(Entry);

const START_MS = 1_792_673_850_000;

const PARAGRAPHS = [
  "The README explains what the project does and how to start with it.",
  "Here is what I found after reading the files: the build script calls `vite build`, and the output lands in `dist/`. Nothing else writes there.",
  "## Summary\n\n- The tests pass.\n- The lint is clean.\n- One warning remains in `src/main.ts`.",
  "```ts\nexport const answer = 42;\nconsole.log(answer);\n```\n\nThat is the whole change.",
  "| File | Lines |\n| --- | ---: |\n| a.ts | 12 |\n| b.ts | 40 |",
];

export const answerText = (turn: number): string =>
  Array.from(
    { length: 1 + (turn % 4) },
    (_, index) => PARAGRAPHS[(turn + index) % PARAGRAPHS.length] ?? ""
  ).join("\n\n");

const PROSE_PER_FRAME = 24;

export const FENCE_LINES = 300;

const FENCE_LINES_PER_FRAME = 4;

const OUTRO_CHARS = 4800;

const fenceLine = (turn: number, line: number): string => {
  const step = Math.floor(line / 5);

  return (
    [
      `export const step${String(step)} = (input: ReadonlyArray<number>): number => {`,
      `  const scaled = input.map((value) => value * ${String(step + turn)});`,
      `  // Step ${String(step)}: add up the scaled values.`,
      "  return scaled.reduce((sum, value) => sum + value, 0);",
      "};",
    ][line % 5] ?? ""
  );
};

export interface StreamedReply {
  readonly text: string;
  readonly frameEnds: ReadonlyArray<number>;
}

export const streamedReply = (turn: number): StreamedReply => {
  const parts: Array<string> = [];

  const prose = (text: string): void => {
    for (let start = 0; start < text.length; start += PROSE_PER_FRAME) {
      parts.push(text.slice(start, start + PROSE_PER_FRAME));
    }
  };

  prose(answerText(turn));
  parts.push("\n\n```", 'rust\nfn main() {\n    println!("step");\n}\n```');
  prose("\n\nAnd the module itself:");
  parts.push("\n\n```", "ts");

  for (let line = 0; line < FENCE_LINES; line += FENCE_LINES_PER_FRAME) {
    parts.push(
      Array.from(
        { length: Math.min(FENCE_LINES_PER_FRAME, FENCE_LINES - line) },
        (_, offset) => `\n${fenceLine(turn, line + offset)}`
      ).join("")
    );
  }

  parts.push("\n```");

  const outro = answerText(turn + 1);

  prose(
    `\n\n${Array.from({ length: Math.ceil(OUTRO_CHARS / outro.length) }, () => outro).join("\n\n")}`
  );

  const frameEnds: Array<number> = [];
  let end = 0;

  for (const part of parts) {
    end += part.length;
    frameEnds.push(end);
  }

  return { text: parts.join(""), frameEnds };
};

const at = (turn: number): number => START_MS + turn * 10_000;

const userEntry = (
  id: number,
  conversationId: number,
  text: string,
  timestamp: number
) =>
  decodeEntry({
    id,
    conversationId,
    kind: "cairn.user",
    model: [{ role: "user", content: [{ type: "text", text }], timestamp }],
    data: { from: "owner@github", attachments: [] },
  });

const assistantEntry = (
  id: number,
  conversationId: number,
  content: Schema.Json,
  stopReason: string,
  timestamp: number
) =>
  decodeEntry({
    id,
    conversationId,
    kind: "pi.assistant",
    model: [
      { role: "assistant", content, stopReason, timestamp, durationMs: 400 },
    ],
  });

const toolResultEntry = (
  id: number,
  conversationId: number,
  callId: string,
  text: string,
  timestamp: number
) =>
  decodeEntry({
    id,
    conversationId,
    kind: "pi.tool-result",
    model: [
      {
        role: "toolResult",
        toolCallId: callId,
        toolName: "bash",
        content: [{ type: "text", text }],
        isError: false,
        timestamp,
        durationMs: 20,
      },
    ],
  });

const turnEntries = (conversationId: number, turn: number, id: number) => {
  const callId = `call-${conversationId}-${turn}`;

  return [
    userEntry(
      id,
      conversationId,
      `Question ${turn}: what does step ${turn} change?`,
      at(turn)
    ),
    assistantEntry(
      id + 1,
      conversationId,
      [
        { type: "text", text: "Let me look." },
        {
          type: "toolCall",
          id: callId,
          name: "bash",
          arguments: { command: `ls -la src/step-${turn}` },
        },
      ],
      "toolUse",
      at(turn) + 1000
    ),
    toolResultEntry(
      id + 2,
      conversationId,
      callId,
      `total ${turn}\n-rw-r--r-- 1 me me 120 a.ts`,
      at(turn) + 1500
    ),
    assistantEntry(
      id + 3,
      conversationId,
      [{ type: "text", text: answerText(turn) }],
      "stop",
      at(turn) + 3000
    ),
  ];
};

export const syntheticThread = (
  conversationId: number,
  turns: number
): ThreadViewState => {
  const empty = decodeView({
    conversation: { id: conversationId },
    entries: [],
    docs: { "pi.live": {} },
  });

  return {
    seq: 1,
    view: {
      ...empty,
      entries: Array.from({ length: turns }, (_, turn) =>
        turnEntries(conversationId, turn, 1 + turn * 4)
      ).flat(),
    },
    entriesOffset: 0,
    hasMoreHistory: false,
    older: [],
  };
};

export const startReply = (
  state: ThreadViewState,
  turn: number
): ThreadViewState => {
  const id = (state.view.entries.at(-1)?.id ?? 0) + 1;

  return {
    ...state,
    seq: state.seq + 1,
    view: {
      ...state.view,
      entries: [
        ...state.view.entries,
        userEntry(
          id,
          state.view.conversation.id,
          `Stream ${turn}: go on.`,
          at(turn)
        ),
      ],
      docs: { ...state.view.docs, "pi.live": { run: { id: `run-${turn}` } } },
    },
  };
};

export const growReply = (
  state: ThreadViewState,
  turn: number,
  text: string
): ThreadViewState => ({
  ...state,
  seq: state.seq + 1,
  view: {
    ...state.view,
    docs: {
      ...state.view.docs,
      "pi.live": {
        run: { id: `run-${turn}` },
        generation: {
          message: {
            role: "assistant",
            content: [{ type: "text", text }],
            stopReason: "stop",
            timestamp: at(turn) + 500,
          },
        },
      },
    },
  },
});

export const commitReply = (
  state: ThreadViewState,
  turn: number,
  text: string
): ThreadViewState => {
  const id = (state.view.entries.at(-1)?.id ?? 0) + 1;

  return {
    ...state,
    seq: state.seq + 1,
    view: {
      ...state.view,
      entries: [
        ...state.view.entries,
        assistantEntry(
          id,
          state.view.conversation.id,
          [{ type: "text", text }],
          "stop",
          at(turn) + 500
        ),
      ],
      docs: { ...state.view.docs, "pi.live": {} },
    },
  };
};

export const userEntryIdOf = (turn: number): number => 1 + turn * 4;

export const turnOfUserEntry = (entryId: number): number =>
  Math.floor((entryId - 1) / 4);

export const insertTurn = (
  state: ThreadViewState,
  turn: number,
  id: number
): ThreadViewState => {
  const conversationId = state.view.conversation.id;

  const before = state.view.entries.findIndex(
    (entry) => entry.id === userEntryIdOf(turn)
  );

  if (before === -1) {
    return state;
  }

  const timestamp = at(turn) - 5000;

  return {
    ...state,
    seq: state.seq + 1,
    view: {
      ...state.view,
      entries: [
        ...state.view.entries.slice(0, before),
        userEntry(id, conversationId, "A question from a subagent.", timestamp),
        assistantEntry(
          id + 1,
          conversationId,
          [{ type: "text", text: answerText(2) }],
          "stop",
          timestamp + 1000
        ),
        ...state.view.entries.slice(before),
      ],
    },
  };
};

export const removeTurn = (
  state: ThreadViewState,
  turn: number
): ThreadViewState => {
  const first = userEntryIdOf(turn);

  return {
    ...state,
    seq: state.seq + 1,
    view: {
      ...state.view,
      entries: state.view.entries.filter(
        (entry) => entry.id < first || entry.id >= first + 4
      ),
    },
  };
};

export const landCheckpoint = (
  state: ThreadViewState,
  turn: number,
  id: number
): ThreadViewState => ({
  ...state,
  seq: state.seq + 1,
  view: {
    ...state.view,
    entries: [
      ...state.view.entries,
      decodeEntry({
        id,
        conversationId: state.view.conversation.id,
        kind: "cairn.checkpoint",
        data: {
          turn: turn + 1,
          ref: `refs/cairn/checkpoints/synthetic/turn/${String(turn + 1)}`,
          headOid: null,
          capturedAt: at(turn) + 4000,
          files: [
            {
              path: `src/step-${String(turn)}/a.ts`,
              additions: 4,
              deletions: 1,
            },
            {
              path: `src/step-${String(turn)}/b.ts`,
              additions: 2,
              deletions: 0,
            },
          ],
          moreFiles: 0,
          userEntryId: userEntryIdOf(turn),
        },
      }),
    ],
  },
});
