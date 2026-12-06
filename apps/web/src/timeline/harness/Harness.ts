// The transcript alone, for judges/transcript-scroll.ts: two synthetic threads (2,100 rows and a
// short one) shown through the real transcript component (`Timeline.ts`), with buttons to switch threads and to
// stream replies at the end of the long one. No brain, no socket: the thread views are built here.
//
// More buttons change thread A above the reader: `insert-above` puts a turn in front of a prompt a
// few rows above the first visible row, as an escalated question's card lands; `arrive` lands a
// checkpoint for a settled turn above it, so that turn's answer gains its changed-files card late.
// `insert-far` and `arrive-far` make the same changes far enough above that the rows they touch
// are parked, so the list measures them off-screen before they take room; `remove-far` takes a
// parked turn out, so only a gap's height changes.
//
// `?broken=` turns on one of the list's broken controls (list/Model.ts), so the judge can show a
// check fails without what it guards: `estimate` lays rows the list never drew out at an estimate
// (the range check), `reflow` keeps the raw `scrollTop` through a width change and `bookmark` only
// the reader's row (the reflow check), `anchor` lets a change above the reader move what they see
// (the insert and arrive checks), `extend` windows the list around the lagging `scrollTop`
// (the extend check), and `wheel` stops following on any wheel up, even one a nested scroller
// takes (the nested-wheel check).
//
// It draws the app's transcript (look track L7: `timeline/View.ts` and its rows, in the design
// tokens), mounted with `BrowserHost` over a connection that is never open.

import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import {
  Duration,
  Effect,
  Function,
  Layer,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";

import { CairnConnection } from "../../connection/Connection.ts";
import type { BrokenControl } from "../list/Model.ts";
import { freshUi } from "../Model.ts";
import { transcriptOf } from "../Rows.ts";
import { TimelineComponent } from "../Timeline.ts";

import "../../tokens.css";
import {
  commitReply,
  growReply,
  insertTurn,
  landCheckpoint,
  removeTurn,
  startReply,
  streamedReply,
  syntheticThread,
  turnOfUserEntry,
} from "./Fixture.ts";
import type { StreamedReply } from "./Fixture.ts";

const ThreadView = Schema.declare(
  (input): input is ThreadViewState =>
    Predicate.isObject(input) && Predicate.hasProperty(input, "view")
);

const ThreadName = Schema.Literals(["a", "b"]);

/** Where a change to thread A lands: a turn's prompt or its answer. */
const Wanted = Schema.Literals(["prompt", "answer"]);

type Wanted = typeof Wanted.Type;

/** What a change to thread A does: put a turn in front, land a checkpoint, or take a turn out. */
const Change = Schema.Literals(["insert", "arrive", "remove"]);

type Change = typeof Change.Type;

const Model = Schema.Struct({
  current: ThreadName,
  a: ThreadView,
  b: ThreadView,
  streaming: Schema.Boolean,
  turn: Schema.Int,
  frame: Schema.Int,
  /** The next id for an entry the harness adds above the reader. */
  nextId: Schema.Int,
  /** How many changes the buttons that change thread A above the reader made. */
  landed: Schema.Int,
});

type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  ClickedThread: { id: ThreadName },
  ClickedStream: { on: Schema.Boolean },
  ClickedInsertAbove: { far: Schema.Boolean },
  ClickedArrive: { far: Schema.Boolean },
  ClickedRemoveFar: {},
  /** The reader's row, read off the scroller, for the change the button asked for. */
  ReadPlace: {
    change: Change,
    wanted: Wanted,
    far: Schema.Boolean,
    key: Schema.Option(Schema.String),
  },
  Ticked: {},
});

type Message = typeof Message.Type;

const LONG_TURNS = 700;

const Broken = Schema.Literals([
  "estimate",
  "reflow",
  "anchor",
  "extend",
  "bookmark",
  "wheel",
]);

const broken: BrokenControl = Option.getOrElse(
  Schema.decodeUnknownOption(Broken)(
    new URLSearchParams(location.search).get("broken")
  ),
  () => "none" as const
);

document.documentElement.dataset.ui = "next";

/** Ids for added entries, clear of the synthetic threads' own. */
const FIRST_ADDED_ID = 1_000_000;

/** How many rows above the first visible one a change lands, at least: wholly off screen. */
const ROWS_ABOVE = 3;

/** How many rows above the first visible one a far change lands, at least: parked, not drawn. */
const ROWS_FAR_ABOVE = 60;

const TICK = Duration.millis(40);

/** The reply of the turn streaming now, built once per turn rather than once per tick. */
const replies = new Map<number, StreamedReply>();

const replyOf = (turn: number): StreamedReply => {
  const built = replies.get(turn);

  if (built !== undefined) {
    return built;
  }

  const reply = streamedReply(turn);

  replies.clear();
  replies.set(turn, reply);

  return reply;
};

const stateOf = (model: Model) => (model.current === "a" ? model.a : model.b);

/**
 * Reads the reader's row off the transcript's scroller (`data-place-key`, which the list draws
 * from its Model) once the click that asked for a change has rendered.
 */
const ReadReaderPlace = Command.make(
  "ReadReaderPlace",
  { args: { change: Change, wanted: Wanted, far: Schema.Boolean } },
  ({ change, far, wanted }) =>
    Effect.sync(() => {
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="timeline-scroll"]'
      );

      return Message.ReadPlace({
        change,
        wanted,
        far,
        key: Option.fromUndefinedOr(scroller?.dataset.placeKey),
      });
    })
);

/**
 * The turn a change lands in: the prompt (`prompt`) or answer (`answer`) of thread A's first
 * original turn at least `rowsAbove` rows above the reader's row `key`, walking up. Thread A's
 * rows are read with nothing opened, as the judge leaves them before it changes thread A.
 */
const turnAbove = (
  model: Model,
  key: string,
  wanted: Wanted,
  rowsAbove: number
): Option.Option<number> => {
  if (model.current !== "a") {
    return Option.none();
  }

  const { items } = transcriptOf(
    "a",
    Option.some(model.a),
    freshUi(Option.some("a")),
    Option.none()
  );

  const first = items.findIndex((item) => item.id === key);

  for (let index = first - rowsAbove; index >= 0; index -= 1) {
    const item = items[index];

    if (item?.kind === "message") {
      const userEntryId = Number(item.message.turnId.replace("turn:", ""));

      const fits =
        userEntryId < FIRST_ADDED_ID &&
        (wanted === "prompt"
          ? item.message.role === "user"
          : item.message.role === "assistant" &&
            Option.isNone(item.changedFiles));

      if (fits) {
        return Option.some(turnOfUserEntry(userEntryId));
      }
    }
  }

  return Option.none();
};

const CHANGES: Readonly<
  Record<
    Change,
    (state: ThreadViewState, turn: number, id: number) => ThreadViewState
  >
> = {
  insert: insertTurn,
  arrive: landCheckpoint,
  remove: (state, turn) => removeTurn(state, turn),
};

const landAbove = (
  model: Model,
  change: Change,
  wanted: Wanted,
  far: boolean,
  key: Option.Option<string>
): Model =>
  Option.match(
    Option.flatMap(key, (row) =>
      turnAbove(model, row, wanted, far ? ROWS_FAR_ABOVE : ROWS_ABOVE)
    ),
    {
      onNone: () => model,
      onSome: (turn) => ({
        ...model,
        a: CHANGES[change](model.a, turn, model.nextId),
        nextId: model.nextId + 2,
        landed: model.landed + 1,
      }),
    }
  );

const tick = (model: Model): Model => {
  const reply = replyOf(model.turn);
  const end = reply.frameEnds[model.frame];

  if (end !== undefined && end < reply.text.length) {
    return {
      ...model,
      a: growReply(model.a, model.turn, reply.text.slice(0, end)),
      frame: model.frame + 1,
    };
  }

  const turn = model.turn + 1;

  return {
    ...model,
    a: startReply(commitReply(model.a, model.turn, reply.text), turn),
    turn,
    frame: 0,
  };
};

const BUTTON_CLASS =
  "rounded-md border border-border px-2 py-1 text-xs hover:bg-accent";

const button = (
  h: Html.H<Message>,
  testId: string,
  label: string,
  message: Message
) =>
  h.button
    .attr("type", "button")
    .attr("data-testid", testId)
    .on("click", message)
    .class(BUTTON_CLASS)
    .children(label);

const NO_SHELLS = Option.none();

const Harness = Html.component({
  name: "TranscriptHarness",
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: () => ({
    current: "a" as const,
    a: syntheticThread(1, LONG_TURNS),
    b: syntheticThread(2, 40),
    streaming: false,
    turn: LONG_TURNS,
    frame: 0,
    nextId: FIRST_ADDED_ID,
    landed: 0,
  }),
  update: {
    ClickedThread: ($, { id }) => $.evolve({ current: id }),
    ClickedStream: ($, { on }) =>
      on && !$.model.streaming
        ? $.evolve({
            streaming: true,
            a: startReply($.model.a, $.model.turn),
          })
        : $.evolve({ streaming: on }),
    ClickedInsertAbove: ($, { far }) =>
      $.run(ReadReaderPlace.make({ change: "insert", wanted: "prompt", far })),
    ClickedArrive: ($, { far }) =>
      $.run(ReadReaderPlace.make({ change: "arrive", wanted: "answer", far })),
    ClickedRemoveFar: ($) =>
      $.run(
        ReadReaderPlace.make({ change: "remove", wanted: "prompt", far: true })
      ),
    ReadPlace: ($, { change, far, key, wanted }) =>
      landAbove($.model, change, wanted, far, key),
    Ticked: ($) =>
      $.model.streaming && $.model.current === "a" ? tick($.model) : $.model,
  },
  subscriptions: ({ model }) => [
    model.streaming &&
      Subscription.make(
        "tick",
        Stream.tick(TICK).pipe(Stream.as(Message.Ticked()))
      ),
  ],
  view: (h, model) =>
    h.div
      .attr("data-ui", "next")
      .class("flex h-dvh flex-col bg-background text-foreground")
      .children(
        h.div.class("flex gap-2 border-b border-border p-2").children(
          button(h, "switch-a", "Thread A", Message.ClickedThread({ id: "a" })),
          button(h, "switch-b", "Thread B", Message.ClickedThread({ id: "b" })),
          button(h, "stream-on", "Stream", Message.ClickedStream({ on: true })),
          button(h, "stream-off", "Stop", Message.ClickedStream({ on: false })),
          button(
            h,
            "insert-above",
            "Insert above",
            Message.ClickedInsertAbove({ far: false })
          ),
          button(h, "arrive", "Arrive", Message.ClickedArrive({ far: false })),
          button(
            h,
            "insert-far",
            "Insert far",
            Message.ClickedInsertAbove({ far: true })
          ),
          button(
            h,
            "arrive-far",
            "Arrive far",
            Message.ClickedArrive({ far: true })
          ),
          button(h, "remove-far", "Remove far", Message.ClickedRemoveFar()),
          h.span
            .attr("data-testid", "landed")
            .attr("data-count", String(model.landed))
            .class("self-center text-xs text-muted-foreground")
            .children(`${String(model.landed)} landed`)
        ),
        // The harness neither pages history nor sends: the transcript's events are dropped.
        TimelineComponent(h, {
          props: {
            threadId: Option.some(model.current),
            state: Option.some(stateOf(model)),
            workspaceRoot: Option.none(),
            subagents: NO_SHELLS,
            queuedSends: [],
            broken,
          },
          onEmit: {
            ReceivedHistory: Function.constUndefined,
            RequestedSend: Function.constUndefined,
            RequestedDiff: Function.constUndefined,
          },
        })
      ),
});

const root = document.querySelector("#root");

if (root instanceof HTMLElement) {
  BrowserHost.mount(Harness, {}, root).pipe(
    Layer.provide(CairnConnection.layerDisconnected),
    Layer.launch,
    Effect.runFork
  );
}
