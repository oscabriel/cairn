import { SetModel, ThreadNotFound } from "@cairn/domain/aggregates/Thread";
import { BRAIN_KEY, ThreadId } from "@cairn/domain/Ids";
import type { ModelSpec, Permissions } from "@cairn/domain/Types";
import {
  ShellSidebar,
  shellSidebarOf,
} from "@cairn/domain/views/ShellSidebarView";
import { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option, Queue, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Rpc } from "effect/rpc";
import { Command, Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { CairnUi, mountBrainUi } from "../src/queries/CairnUi.ts";
import type { Dial, HeldReply, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, holdReply, serverOf, urlOf } from "./FakeBrain.ts";
import {
  AT,
  detailOf,
  OPUS,
  PROJECT,
  SONNET,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const CHILD = ThreadId.make("thread-seedlings");

const DOMAIN_PATH = "/api/domain/";

const EDITS: Permissions = { mode: "auto-accept-edits", allow: ["bash"] };

const idle = {
  activity: "idle",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
} as const;

const sidebarOf = (model: Option.Option<ModelSpec>): ShellSidebar =>
  shellSidebarOf({
    projects: [
      {
        projectId: PROJECT,
        title: "Garden",
        root: "/home/garden",
        isScratch: false,
        projectThreadId: Option.some(THREAD),
        earlierThreadIds: [],
      },
    ],
    threads: [
      {
        threadId: THREAD,
        projectId: PROJECT,
        lineage: Option.none(),
        title: Option.some("Garden planner"),
        model,
        run: idle,
        requestedAt: AT,
        branch: Option.none(),
        spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
      },
      {
        threadId: CHILD,
        projectId: PROJECT,
        lineage: Option.some({
          parentThreadId: THREAD,
          rootThreadId: THREAD,
          relation: "subagent",
        }),
        title: Option.some("Seedlings"),
        model: Option.none(),
        run: idle,
        requestedAt: AT,
        branch: Option.none(),
        spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
      },
    ],
    requests: [],
    goals: [],
    visits: [],
  });

const SIDEBAR = viewOf(sidebarOf(Option.some(SONNET)));

const DETAIL = detailOf(threadRecord({ model: Option.some(SONNET) }), {
  children: [
    {
      threadId: CHILD,
      thread: threadRecord({ title: Option.some("Seedlings") }),
    },
  ],
});

const stateOf = <State>(snapshot: {
  readonly state: Option.Option<State>;
}): State => Option.getOrThrow(snapshot.state);

const patchedDetail = (
  patches: ReadonlyArray<Query.Patch>,
  key: ThreadId
): ThreadDetail =>
  stateOf(
    Query.applyPatches(patches, CairnUi.ThreadDetailView, { key }, DETAIL)
  );

const patchedSidebar = (patches: ReadonlyArray<Query.Patch>): ShellSidebar =>
  stateOf(
    Query.applyPatches(
      patches,
      CairnUi.ShellSidebarView,
      { key: BRAIN_KEY },
      SIDEBAR
    )
  );

const recordOf = (detail: ThreadDetail) =>
  detail.thread._tag === "Thread" ? Option.some(detail.thread) : Option.none();

describe("thread settings patches", () => {
  it("shows a picked model on the thread record and its sidebar row", () => {
    const patches = CairnUi.SetModel.make({
      input: { threadId: THREAD, model: OPUS },
    }).optimistic;
    const sidebar = patchedSidebar(patches);

    assert.deepStrictEqual(
      Option.flatMap(recordOf(patchedDetail(patches, THREAD)), (t) => t.model),
      Option.some(OPUS)
    );
    assert.deepStrictEqual(
      sidebar.threads.map((thread) => thread.model),
      [Option.some(OPUS), Option.none()]
    );
    assert.deepStrictEqual(
      sidebar.rows.map((row) =>
        Option.flatMap(row.projectThread, (shown) => shown.model)
      ),
      [Option.some(OPUS)]
    );
  });

  it("shows a new title on the thread, on its line under a parent and in the sidebar", () => {
    const patches = CairnUi.RenameThread.make({
      input: { threadId: CHILD, title: "Seed trays" },
    }).optimistic;
    const parent = patchedDetail(patches, THREAD);
    const sidebar = patchedSidebar(patches);

    assert.deepStrictEqual(
      Option.flatMap(recordOf(parent), (thread) => thread.title),
      Option.some("Garden planner")
    );
    assert.deepStrictEqual(
      parent.children.map((child) => child.thread.title),
      [Option.some("Seed trays")]
    );
    assert.deepStrictEqual(
      Option.flatMap(
        recordOf(
          stateOf(
            Query.applyPatches(
              patches,
              CairnUi.ThreadDetailView,
              { key: CHILD },
              detailOf(threadRecord({ title: Option.some("Seedlings") }))
            )
          )
        ),
        (thread) => thread.title
      ),
      Option.some("Seed trays")
    );
    assert.deepStrictEqual(
      sidebar.threads.map((thread) => thread.title),
      [Option.some("Garden planner"), Option.some("Seed trays")]
    );
    assert.deepStrictEqual(
      sidebar.rows.flatMap((row) => row.managed.map((shown) => shown.title)),
      [Option.some("Seed trays")]
    );
  });

  it("shows a picked permission mode on the thread record only", () => {
    const patches = CairnUi.SetPermissions.make({
      input: {
        threadId: THREAD,
        permissions: EDITS,
      },
    }).optimistic;

    assert.deepStrictEqual(
      Option.map(
        recordOf(patchedDetail(patches, THREAD)),
        (thread) => thread.permissions
      ),
      Option.some(EDITS)
    );
    assert.deepStrictEqual(patchedSidebar(patches), stateOf(SIDEBAR));
  });

  it("leaves another thread's view as the brain sent it", () => {
    const patches = CairnUi.SetModel.make({
      input: { threadId: ThreadId.make("thread-elsewhere"), model: OPUS },
    }).optimistic;

    assert.deepStrictEqual(
      Query.applyPatches(
        patches,
        CairnUi.ThreadDetailView,
        { key: THREAD },
        DETAIL
      ),
      DETAIL
    );
    assert.deepStrictEqual(patchedSidebar(patches), stateOf(SIDEBAR));
  });
});

const ProbeMessage = UiSchema.TaggedEnum({
  ClickedOpus: {},
  Answered: { outcome: Schema.String },
});

const shownModel = (model: Option.Option<ModelSpec>): string =>
  Option.getOrElse(model, () => "no model");

const Probe = Html.component({
  name: "SettingsProbe",
  props: Schema.Struct({}),
  model: Schema.Struct({ outcome: Schema.String }),
  message: ProbeMessage,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: () => ({ key: THREAD }),
    },
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
}).make({
  init: () => ({ outcome: "none" }),
  update: {
    ClickedOpus: ($) =>
      $.run(
        CairnUi.SetModel.make({
          input: { threadId: THREAD, model: OPUS },
        }).pipe(
          Command.match({
            onSuccess: () => ProbeMessage.Answered({ outcome: "accepted" }),
            onFailure: (failure) =>
              ProbeMessage.Answered({ outcome: failure._tag }),
          })
        )
      ),
    Answered: (_$, { outcome }) => ({ outcome }),
  },
  view: (h, model) => {
    const headerModel = AsyncResult.isSuccess(h.queries.detail)
      ? Option.flatMap(h.queries.detail.value.state, (detail) =>
          Option.flatMap(recordOf(detail), (thread) => thread.model)
        )
      : Option.none();
    const rowModel = AsyncResult.isSuccess(h.queries.sidebar)
      ? Option.flatMap(h.queries.sidebar.value.state, (sidebar) =>
          Option.flatMap(
            Option.fromUndefinedOr(sidebar.threads[0]),
            (thread) => thread.model
          )
        )
      : Option.none();

    return h.div.children(
      h.p.attr("data-shown", "header").children(shownModel(headerModel)),
      h.p.attr("data-shown", "row").children(shownModel(rowModel)),
      h.p.attr("data-shown", "outcome").children(model.outcome),
      h.button.on("click", ProbeMessage.ClickedOpus()).children("Pick Opus")
    );
  },
});

const RequestLine = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Finite]),
    tag: Schema.String,
  })
);

const decodeRequest = Schema.decodeUnknownOption(RequestLine);

const snapshotExit = <State extends Schema.Top>(state: State) =>
  Schema.toCodecJson(
    Schema.Exit(
      Schema.Struct({
        state: Schema.NullOr(state),
        cursor: Schema.Finite,
        position: Schema.Null,
      }),
      Schema.Never,
      Schema.Defect()
    )
  );

const encodeDetailExit = Schema.encodeEffect(snapshotExit(ThreadDetail));

const encodeSidebarExit = Schema.encodeEffect(snapshotExit(ShellSidebar));

const encodeSetModelExit = Schema.encodeEffect(
  Schema.toCodecJson(Rpc.exitSchema(SetModel.rpc))
);

const domainRoute =
  (replies: ReadonlyMap<string, unknown>) =>
  (request: SeenRequest): Option.Option<Response> => {
    if (request.method !== "POST" || request.path !== DOMAIN_PATH) {
      return Option.none();
    }

    return Option.flatMap(
      Option.flatMap(request.body, decodeRequest),
      ({ id, tag }) =>
        Option.map(
          Option.fromUndefinedOr(replies.get(tag)),
          (exit) =>
            new Response(
              `${JSON.stringify({ _tag: "Exit", requestId: id, exit })}\n`,
              { headers: { "content-type": "application/x-ndjson" } }
            )
        )
    );
  };

const Answer = Schema.Literals(["accepts", "refuses"]);

type Answer = typeof Answer.Type;

const brainReplies = Effect.fn("OptimisticSettings.brainReplies")(function* (
  answer: Answer
) {
  const setModel =
    answer === "accepts"
      ? Exit.succeed({
          reply: undefined,
          stream: "Thread/thread-garden",
          version: 3,
          commits: [{ stream: "Thread/thread-garden", version: 3 }],
        })
      : Exit.fail(new ThreadNotFound({ threadId: THREAD }));

  return new Map<string, unknown>([
    [
      "ThreadDetailView.snapshot",
      yield* encodeDetailExit(
        Exit.succeed({ state: stateOf(DETAIL), cursor: 1, position: null })
      ),
    ],
    [
      "ShellSidebarView.snapshot",
      yield* encodeSidebarExit(
        Exit.succeed({ state: stateOf(SIDEBAR), cursor: 1, position: null })
      ),
    ],
    ["SetModel", yield* encodeSetModelExit(setModel)],
  ]);
});

const shown = (slot: string) => Locator.attr("data-shown", slot);

const pickingOpus = <A, E, R>(
  answer: Answer,
  then: (
    play: HtmlPlay.HtmlPlay<
      { readonly outcome: string },
      typeof ProbeMessage.Type,
      never,
      object
    >,
    held: HeldReply,
    picked: SeenRequest
  ) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const dials = yield* Queue.unbounded<Dial>();
    const target = {
      baseUrl: urlOf(`http://${attic.host}`),
      token: Option.some(Redacted.make(attic.token)),
    };

    attic.routes.push(domainRoute(yield* brainReplies(answer)));

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Probe, {});

        yield* play.expect(shown("header")).toHaveText(SONNET);
        yield* play.expect(shown("row")).toHaveText(SONNET);

        const held = yield* holdReply(attic, "POST", DOMAIN_PATH);

        yield* play.click(HtmlLocator.role("button", { name: "Pick Opus" }));

        return yield* then(play, held, yield* held.arrived);
      })
    ).pipe(
      Effect.provide(
        mountBrainUi(target).pipe(
          Layer.provideMerge(fakeBrainsLayer([attic], [], dials, false)),
          Layer.provideMerge(TestHost.layer())
        )
      )
    );
  });

describe("optimistic thread settings", () => {
  it.effect(
    "shows a picked model while the brain holds its answer and keeps it once accepted",
    () =>
      pickingOpus("accepts", (play, held, picked) =>
        Effect.gen(function* () {
          assert.include(
            Option.getOrElse(picked.body, () => ""),
            OPUS
          );
          yield* play.expect(shown("outcome")).toHaveText("none");
          yield* play.expect(shown("header")).toHaveText(OPUS);
          yield* play.expect(shown("row")).toHaveText(OPUS);

          yield* held.release;

          yield* play.expect(shown("outcome")).toHaveText("accepted");
          yield* play.expect(shown("header")).toHaveText(OPUS);
          yield* play.expect(shown("row")).toHaveText(OPUS);
        })
      )
  );

  it.effect("puts the old model back when the brain refuses the pick", () =>
    pickingOpus("refuses", (play, held) =>
      Effect.gen(function* () {
        yield* play.expect(shown("outcome")).toHaveText("none");
        yield* play.expect(shown("header")).toHaveText(OPUS);
        yield* play.expect(shown("row")).toHaveText(OPUS);

        yield* held.release;

        yield* play.expect(shown("outcome")).toHaveText("Rejected");
        yield* play.expect(shown("header")).toHaveText(SONNET);
        yield* play.expect(shown("row")).toHaveText(SONNET);
      })
    )
  );
});
