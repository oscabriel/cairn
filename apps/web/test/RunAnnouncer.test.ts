import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import {
  nextAnnouncement,
  QuietAnnouncer,
  RunAnnouncerMessage,
  RunAnnouncerNoDeps,
} from "../src/features/thread/RunAnnouncer.ts";
import type {
  AnnouncerMemory,
  RunMark,
  RunSnapshot,
} from "../src/features/thread/RunAnnouncer.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptState } from "../src/queries/TranscriptState.ts";
import type {
  LiveToolSlot,
  TranscriptItem,
} from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  approvalLine,
  approvalOf,
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const step = (key: string, label: string): RunMark => ({ key, label });

const snapshot = (fields: Partial<RunSnapshot> = {}): RunSnapshot => ({
  phase: "idle",
  outcome: "Completed",
  requests: [],
  steps: [],
  ...fields,
});

interface Heard {
  readonly lines: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<string>;
}

const heardOver = (snapshots: ReadonlyArray<RunSnapshot>): Heard => {
  let memory: Option.Option<AnnouncerMemory> = Option.none();
  const lines: Array<string> = [];
  const steps: Array<string> = [];

  for (const next of snapshots) {
    const announced = nextAnnouncement(memory, next);

    memory = Option.some(announced.memory);
    lines.push(...announced.lines);
    steps.push(...Option.toArray(announced.step));
  }

  return { lines, steps };
};

describe("the run announcer's decisions", () => {
  it("says nothing about what the thread held when it opened", () => {
    const heard = heardOver([
      snapshot({
        phase: "working",
        requests: [step("approval-1", "Needs approval")],
        steps: [step("call-1", "Read src/main.ts")],
      }),
    ]);

    assert.deepStrictEqual(heard, { lines: [], steps: [] });
  });

  it("says each new step once and the turn's ending once", () => {
    const heard = heardOver([
      snapshot(),
      snapshot({ phase: "working" }),
      snapshot({ phase: "working", steps: [step("call-1", "Read a.ts")] }),
      snapshot({ phase: "working", steps: [step("call-1", "Read a.ts")] }),
      snapshot({
        phase: "working",
        steps: [step("call-1", "Read a.ts"), step("call-2", "Ran pnpm test")],
      }),
      snapshot({ phase: "working", steps: [] }),
      snapshot({ phase: "idle", outcome: "Completed" }),
      snapshot({ phase: "idle", outcome: "Completed" }),
    ]);

    assert.deepStrictEqual(heard, {
      lines: ["Working", "Completed"],
      steps: ["Read a.ts", "Ran pnpm test"],
    });
  });

  it("says a needed approval once, however long it waits", () => {
    const asked = snapshot({
      phase: "working",
      requests: [step("approval-1", "Needs approval")],
    });
    const heard = heardOver([
      snapshot({ phase: "working" }),
      asked,
      asked,
      asked,
      snapshot({ phase: "failed", outcome: "Failed" }),
    ]);

    assert.deepStrictEqual(heard.lines, ["Needs approval", "Failed"]);
  });

  it("announces the ending of a turn already under way when the thread opened", () => {
    const heard = heardOver([
      snapshot({ phase: "working", steps: [step("call-1", "Read a.ts")] }),
      snapshot({ phase: "stopped", outcome: "Stopped" }),
    ]);

    assert.deepStrictEqual(heard, { lines: ["Stopped"], steps: [] });
  });

  it("never names a step for a settled thread", () => {
    const heard = heardOver([
      snapshot(),
      snapshot({ steps: [step("call-9", "Read late.ts")] }),
    ]);

    assert.deepStrictEqual(heard, { lines: [], steps: [] });
  });
});

const slot = (callId: string, argsPreview: string): LiveToolSlot => ({
  callId,
  name: "read",
  status: "running",
  argsPreview,
});

const transcriptWith = (
  text: string,
  tools: ReadonlyArray<LiveToolSlot>
): TranscriptState => {
  const empty = emptyTranscript({ brainId: BRAIN_A, threadId: THREAD });

  return { ...empty, live: { ...empty.live, text, tools } };
};

const working = threadRecord({
  run: {
    activity: "working",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
});

const region = Locator.attr("data-slot", "run-announcer");

const spoken = (s: {
  readonly get: (locator: Locator.Locator) => Locator.Node;
}) => Locator.textOf(s.get(region));

const openAnnouncer = HtmlScene.make(RunAnnouncerNoDeps, {
  brainId: BRAIN_A,
  threadId: THREAD,
});

describe("the run announcer's live region", () => {
  it.effect(
    "speaks the newest step and the approval, never the streamed reply",
    () =>
      Effect.gen(function* () {
        const s = yield* openAnnouncer;
        const gate = approvalLine(
          "approval-7",
          approvalOf({
            _tag: "tool_gate",
            toolName: "bash",
            summary: "Run the test suite",
          })
        );

        s.loaded("detail", detailOf(working))
          .loaded("transcript", transcriptWith("Earlier words", []))
          .expect(region)
          .toHaveText("")
          .loaded(
            "transcript",
            transcriptWith("Earlier words and the next streamed token", [
              slot("call-1", '{"path":"src/garden.ts"}'),
            ])
          )
          .expect(region)
          .toHaveText("Read src/garden.ts");

        assert.notInclude(spoken(s), "streamed");

        s.resolve(QuietAnnouncer, RunAnnouncerMessage.Quieted({ serial: 1 }))
          .loaded("detail", detailOf(working, { approvals: [gate] }))
          .expect(region)
          .toHaveText("Needs approval")
          .resolve(QuietAnnouncer, RunAnnouncerMessage.Quieted({ serial: 2 }));
      })
  );

  it.effect(
    "names a step once it is past pending, by its tool when its arguments were cut off",
    () =>
      Effect.gen(function* () {
        const s = yield* openAnnouncer;
        const cut = '{"path":"notes.md","content":"Raised beds along the';
        const writing = (status: LiveToolSlot["status"]): LiveToolSlot => ({
          callId: "call-3",
          name: "write",
          status,
          argsPreview: cut,
        });

        s.loaded("detail", detailOf(working))
          .loaded("transcript", transcriptWith("", []))
          .loaded("transcript", transcriptWith("", [writing("pending")]))
          .expect(region)
          .toHaveText("")
          .loaded("transcript", transcriptWith("", [writing("running")]))
          .expect(region)
          .toHaveText("Write")
          .resolve(QuietAnnouncer, RunAnnouncerMessage.Quieted({ serial: 1 }));
      })
  );

  it.effect("holds a step that comes inside the quiet gap until it ends", () =>
    Effect.gen(function* () {
      const s = yield* openAnnouncer;

      s.loaded("detail", detailOf(working))
        .loaded("transcript", transcriptWith("", []))
        .loaded(
          "transcript",
          transcriptWith("", [slot("call-1", '{"path":"a.ts"}')])
        );

      const first = spoken(s);

      s.loaded(
        "transcript",
        transcriptWith("", [
          slot("call-1", '{"path":"a.ts"}'),
          slot("call-2", '{"path":"b.ts"}'),
        ])
      );

      assert.strictEqual(spoken(s), first);

      s.resolve(QuietAnnouncer, RunAnnouncerMessage.Quieted({ serial: 1 }));

      assert.notStrictEqual(spoken(s), first);
      assert.include(spoken(s), "b.ts");

      s.resolve(QuietAnnouncer, RunAnnouncerMessage.Quieted({ serial: 2 }));
    })
  );
});

const itemAt = (
  offset: number,
  role: TranscriptItem["role"],
  content: string
): TranscriptItem => ({
  offset,
  entryId: offset + 500,
  kind: "message",
  role,
  from: null,
  content,
  data: null,
  truncated: false,
});

const streaming = applyEvent(
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: 2,
      items: [
        itemAt(0, "user", "Plan the raised beds"),
        itemAt(1, "assistant", "Three beds along the south fence."),
      ],
    },
  }),
  { _tag: "Live", delta: { _tag: "TextDelta", text: "Tomatoes go in the" } }
);

const threadProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  toolVisibility: "showAll",
  panel: "none",
  keyboardScope: "page",
  overlayActive: false,
  isProjectThread: false,
  projectRoot: Option.none(),
} as const;

describe("the transcript for a screen reader", () => {
  it.effect(
    "gives each message an author heading and keeps the streamed reply out of live regions",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", streaming)
          .expectMount(ObserveList({ id: "transcript-thread-garden" }))
          .expect(HtmlLocator.role("heading", { name: "You" }))
          .toHaveCount(1)
          .expect(HtmlLocator.role("heading", { name: "Assistant" }))
          .toHaveCount(2)
          .expect(Locator.attr("data-slot", "live-row"))
          .toHaveAttribute("aria-live", false)
          .expect(Locator.attr("data-slot", "assistant-meta"))
          .toHaveAttribute("data-copy-skip", "");

        assert.strictEqual(
          Scene.children(s.view, RunAnnouncerNoDeps).length,
          1
        );
      })
  );
});
