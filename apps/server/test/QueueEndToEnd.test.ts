import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";

import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient, Reply } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const QUEUE_E2E_LIMIT = testLimit(120_000);

const SPARE_TURNS = 8;

const PROJECT = ProjectId.make("p-e2e-queue");

const OTHER_PROJECT = ProjectId.make("p-e2e-queue-other");

const THREAD = ThreadId.make("t-e2e-queue");

const OTHER = ThreadId.make("t-e2e-queue-other");

interface HeldTurn {
  readonly started: Effect.Effect<void>;
  readonly release: Effect.Effect<void>;
}

interface ScriptedModel {
  readonly requests: Array<ReadonlyArray<string>>;
  readonly turns: ReadonlyArray<HeldTurn>;
  readonly steps: Array<FauxResponseStep>;
}

const userTexts = (messages: ReadonlyArray<Message>): ReadonlyArray<string> =>
  messages.flatMap((message) => {
    if (message.role !== "user") {
      return [];
    }

    if (Predicate.isString(message.content)) {
      return [message.content];
    }

    return message.content.flatMap((block) =>
      block.type === "text" ? [block.text] : []
    );
  });

const abortOf = async (signal: AbortSignal | undefined): Promise<void> => {
  const aborted = Promise.withResolvers<undefined>();

  signal?.addEventListener("abort", () => {
    aborted.resolve(undefined);
  });

  await aborted.promise;
};

const scriptedModel = (
  held: ReadonlyArray<AssistantMessage>
): ScriptedModel => {
  const requests: Array<ReadonlyArray<string>> = [];
  const gates = held.map(() => ({
    started: Promise.withResolvers<undefined>(),
    release: Promise.withResolvers<undefined>(),
  }));
  const heldStep =
    (answer: AssistantMessage, at: number): FauxResponseStep =>
    async (context, options) => {
      const gate = gates[at];

      requests.push(userTexts(context.messages));
      gate?.started.resolve(undefined);
      await Promise.race([gate?.release.promise, abortOf(options?.signal)]);

      return answer;
    };
  const spare =
    (at: number): FauxResponseStep =>
    (context) => {
      requests.push(userTexts(context.messages));

      return textTurn(`answer ${String(at)}`);
    };

  return {
    requests,
    turns: gates.map((gate) => ({
      started: Effect.promise(async () => {
        await gate.started.promise;
      }),
      release: Effect.sync(() => {
        gate.release.resolve(undefined);
      }),
    })),
    steps: [
      ...held.map((answer, at) => heldStep(answer, at)),
      ...Array.from({ length: SPARE_TURNS }, (_, at) => spare(at)),
    ],
  };
};

const turnOf = (model: ScriptedModel, at: number): HeldTurn =>
  Option.getOrThrow(Option.fromUndefinedOr(model.turns[at]));

const fieldOf = (body: unknown, field: string): unknown =>
  Predicate.hasProperty(body, field) ? body[field] : undefined;

const answer = (reply: Reply) => [
  reply.status,
  fieldOf(reply.body, "outcome") ?? fieldOf(reply.body, "code"),
];

const threadOf = (detail: ThreadDetail | null): Option.Option<ThreadRecord> =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const activityOf = (api: CairnClient, threadId: ThreadId) =>
  api.ThreadDetailView.get(threadId).pipe(
    Effect.map((detail) =>
      Option.map(threadOf(detail), ({ run }) => run.activity)
    )
  );

const launch = (api: CairnClient, projectId: ProjectId, threadId: ThreadId) =>
  api.LaunchProjectThread(
    {
      threadId,
      projectId,
      launch: {
        title: Option.none(),
        model: Option.some(FAUX_MODEL),
        workspace: {
          _tag: "ProjectCheckout",
          branch: Option.none(),
          path: Option.none(),
        },
        modeCeiling: "full-access",
        permissions: { mode: "full-access", allow: [] },
        budget: NO_LIMIT_BUDGET,
      },
    },
    { consistency: "strong" }
  );

const addProject = (api: CairnClient, projectId: ProjectId, root: string) =>
  api.AddProject({
    projectId,
    title: Title.make(`Queue actions ${projectId}`),
    root,
    isScratch: false,
  });

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const inputTexts = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "cairn.user" || entry.kind === "pi.user"
      ? [userTexts(entry.model ?? []).join("\n")]
      : []
  );

const queuedTexts = (brain: Brain, threadId: ThreadId) =>
  Effect.map(brain.pi.listQueued(threadId), (rows) =>
    rows.map((row) => row.text)
  );

const queuedIdOf = (brain: Brain, threadId: ThreadId, text: string) =>
  Effect.map(brain.pi.listQueued(threadId), (rows) =>
    Option.getOrThrow(
      Option.fromUndefinedOr(rows.find((row) => row.text === text))
    )
  ).pipe(Effect.map((row) => row.submissionId));

interface World {
  readonly brain: Brain;
  readonly token: string;
  readonly root: string;
  readonly message: (threadId: ThreadId, body: unknown) => Effect.Effect<Reply>;
  readonly change: (
    threadId: ThreadId,
    item: number,
    body: unknown
  ) => Effect.Effect<Reply>;
  readonly clear: (threadId: ThreadId) => Effect.Effect<Reply>;
}

const world = Effect.fnUntraced(function* (prefix: string) {
  const dir = yield* tempDir(prefix);
  const root = path.join(dir, "project");

  mkdirSync(root);
  writeFileSync(path.join(root, "README"), "Herons fish at dawn.\n");

  const brain = yield* Effect.acquireRelease(
    bootBrain({ dataDir: path.join(dir, "brain") }),
    (booted) => booted.stop
  );
  const device = yield* pairDevice(brain, "Queue laptop");
  const base = brain.server.baseUrl;
  const headers = bearer(device.token);

  yield* withApi(brain, device.token, (api) =>
    Effect.andThen(addProject(api, PROJECT, root), launch(api, PROJECT, THREAD))
  );
  yield* harnessIdle(brain, THREAD);

  return {
    brain,
    token: device.token,
    root,
    message: (threadId, body) =>
      postJson(`${base}/api/threads/${threadId}/messages`, body, headers),
    change: (threadId, item, body) =>
      postJson(
        `${base}/api/threads/${threadId}/queue/${String(item)}`,
        body,
        headers
      ),
    clear: (threadId) =>
      postJson(
        `${base}/api/threads/${threadId}/queue`,
        { action: "remove_all" },
        headers
      ),
  } satisfies World;
});

const useModel = (brain: Brain, model: ScriptedModel) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(model.steps);
    });
  });

const ask = (w: World, threadId: ThreadId, requestId: string, text: string) =>
  w.message(threadId, { text, requestId: RequestId.make(requestId) });

describe("the queue panel's actions end to end", () => {
  it.live(
    "remove, edit, move and Send now change what reaches the model, and a placed or foreign message is refused",
    () =>
      Effect.gen(function* () {
        const w = yield* world("cairn-e2e-queue-actions-");
        const model = scriptedModel([
          toolTurn([["read", { path: "README" }]]),
          textTurn("Read it, and saw the steer."),
        ]);
        const first = turnOf(model, 0);
        const afterTool = turnOf(model, 1);

        yield* useModel(w.brain, model);
        yield* ask(w, THREAD, "req-q-first", "first");
        yield* first.started;
        yield* ask(w, THREAD, "req-q-a", "follow-up a");
        yield* ask(w, THREAD, "req-q-b", "follow-up b");
        yield* ask(w, THREAD, "req-q-c", "follow-up c");
        yield* ask(w, THREAD, "req-q-d", "follow-up d");
        yield* eventually(
          "four follow-ups to queue",
          queuedTexts(w.brain, THREAD),
          (texts) => texts.length === 4
        );

        const a = yield* queuedIdOf(w.brain, THREAD, "follow-up a");
        const b = yield* queuedIdOf(w.brain, THREAD, "follow-up b");
        const c = yield* queuedIdOf(w.brain, THREAD, "follow-up c");
        const removed = yield* w.change(THREAD, b, { action: "remove" });
        const edited = yield* w.change(THREAD, a, {
          action: "edit",
          text: "follow-up a, edited",
        });
        const moved = yield* w.change(THREAD, c, { action: "move", before: a });
        const afterMove = yield* queuedTexts(w.brain, THREAD);
        const d = yield* queuedIdOf(w.brain, THREAD, "follow-up d");
        const steered = yield* w.change(THREAD, d, { action: "steer" });
        const staleMove = yield* w.change(THREAD, a, {
          action: "move",
          before: null,
        });
        const badBody = yield* w.change(THREAD, d, { action: "shuffle" });

        yield* first.release;
        yield* afterTool.started;

        const placed = yield* w.change(THREAD, d, { action: "remove" });

        yield* afterTool.release;
        yield* harnessIdle(w.brain, THREAD);
        yield* eventually(
          "the queue to drain",
          queuedTexts(w.brain, THREAD),
          (texts) => texts.length === 0
        );

        const answered = yield* w.change(THREAD, d, { action: "remove" });
        const inputs = inputTexts(yield* w.brain.pi.readEntries(THREAD));

        yield* withApi(w.brain, w.token, (api) =>
          Effect.andThen(
            addProject(api, OTHER_PROJECT, w.root),
            launch(api, OTHER_PROJECT, OTHER)
          )
        );
        yield* harnessIdle(w.brain, OTHER);

        const foreign = yield* w.brain.pi.submitTurn({
          threadId: OTHER,
          requestId: RequestId.make("req-q-other"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("on another thread"),
          attachments: [],
        });
        const fromOther = yield* w.change(
          THREAD,
          Option.getOrThrow(foreign.submissionId),
          { action: "remove" }
        );

        yield* harnessIdle(w.brain, OTHER);

        expect({
          removed: answer(removed),
          edited: answer(edited),
          moved: answer(moved),
          afterMove,
          steered: answer(steered),
          staleMove: answer(staleMove),
          badBody: answer(badBody),
          placed: answer(placed),
          answered: answer(answered),
          fromOther: answer(fromOther),
          inputs,
          sameRunSawSteer: model.requests[1]?.includes("follow-up d"),
          sameRunSawFollowUps: model.requests[1]?.some((text) =>
            text.startsWith("follow-up a")
          ),
          laterRuns: model.requests.slice(2, 4).map((texts) => texts.at(-1)),
          nobodySawRemoved: model.requests.every(
            (texts) => !texts.includes("follow-up b")
          ),
          nobodySawUnedited: model.requests.every(
            (texts) => !texts.includes("follow-up a")
          ),
        }).toStrictEqual({
          removed: [200, "removed"],
          edited: [200, "edited"],
          moved: [200, "moved"],
          afterMove: ["follow-up c", "follow-up a, edited", "follow-up d"],
          steered: [200, "steered"],
          staleMove: [409, "queue_item_gone"],
          badBody: [400, "bad_request"],
          placed: [409, "queue_item_placed"],
          answered: [409, "queue_item_gone"],
          fromOther: [404, "not_found"],
          inputs: [
            "first",
            "follow-up d",
            "follow-up c",
            "follow-up a, edited",
          ],
          sameRunSawSteer: true,
          sameRunSawFollowUps: false,
          laterRuns: ["follow-up c", "follow-up a, edited"],
          nobodySawRemoved: true,
          nobodySawUnedited: true,
        });
      }).pipe(Effect.scoped),
    QUEUE_E2E_LIMIT
  );

  it.live(
    "a Send now made as the run's last answer is in flight reaches the next run with the follow-up before it",
    () =>
      Effect.gen(function* () {
        const w = yield* world("cairn-e2e-queue-run-end-");
        const model = scriptedModel([textTurn("Last answer of the run.")]);
        const last = turnOf(model, 0);

        yield* useModel(w.brain, model);
        yield* ask(w, THREAD, "req-qe-first", "first");
        yield* last.started;
        yield* ask(w, THREAD, "req-qe-a", "waits its turn");
        yield* ask(w, THREAD, "req-qe-b", "steer me in");
        yield* eventually(
          "two follow-ups to queue",
          queuedTexts(w.brain, THREAD),
          (texts) => texts.length === 2
        );

        const steered = yield* w.change(
          THREAD,
          yield* queuedIdOf(w.brain, THREAD, "steer me in"),
          { action: "steer" }
        );

        yield* last.release;
        yield* harnessIdle(w.brain, THREAD);
        yield* eventually(
          "the queue to drain",
          queuedTexts(w.brain, THREAD),
          (texts) => texts.length === 0
        );

        expect({
          steered: answer(steered),
          inputs: inputTexts(yield* w.brain.pi.readEntries(THREAD)),
          nextRunSaw: ["waits its turn", "steer me in"].map(
            (text) => model.requests[1]?.includes(text) ?? false
          ),
        }).toStrictEqual({
          steered: [200, "steered"],
          inputs: ["first", "waits its turn", "steer me in"],
          nextRunSaw: [true, true],
        });
      }).pipe(Effect.scoped),
    QUEUE_E2E_LIMIT
  );

  it.live(
    "Resume places a stopped thread's held queue in order, and Remove all drops it",
    () =>
      Effect.gen(function* () {
        const w = yield* world("cairn-e2e-queue-held-");
        const model = scriptedModel([textTurn("Stopped answer.")]);
        const first = turnOf(model, 0);
        const stop = withApi(w.brain, w.token, (api) =>
          Effect.gen(function* () {
            yield* api.RequestStop(
              { threadId: THREAD, subagents: "stop" },
              { consistency: "strong" }
            );
            yield* eventually(
              "the run to stop",
              activityOf(api, THREAD),
              (activity) => Option.contains(activity, "stopped")
            );
          })
        );

        yield* useModel(w.brain, model);
        yield* ask(w, THREAD, "req-qh-first", "first");
        yield* first.started;
        yield* ask(w, THREAD, "req-qh-a", "held a");
        yield* ask(w, THREAD, "req-qh-b", "held b");
        yield* eventually(
          "two follow-ups to queue",
          queuedTexts(w.brain, THREAD),
          (texts) => texts.length === 2
        );
        yield* stop;
        yield* harnessIdle(w.brain, THREAD);

        const held = yield* queuedTexts(w.brain, THREAD);
        const steerHeld = yield* w.change(
          THREAD,
          yield* queuedIdOf(w.brain, THREAD, "held a"),
          { action: "steer" }
        );
        const resumed = yield* w.message(THREAD, {
          continue: true,
          requestId: RequestId.make("req-qh-resume"),
        });

        yield* eventually(
          "the held queue to be placed",
          Effect.map(w.brain.pi.readEntries(THREAD), inputTexts),
          (inputs) => inputs.length === 3
        );
        yield* harnessIdle(w.brain, THREAD);

        const afterResume = inputTexts(yield* w.brain.pi.readEntries(THREAD));
        const second = scriptedModel([textTurn("Stopped again.")]);

        yield* useModel(w.brain, second);
        yield* ask(w, THREAD, "req-qh-second", "second");
        yield* turnOf(second, 0).started;
        yield* ask(w, THREAD, "req-qh-c", "held c");
        yield* ask(w, THREAD, "req-qh-d", "held d");
        yield* eventually(
          "two more follow-ups to queue",
          queuedTexts(w.brain, THREAD),
          (texts) => texts.length === 2
        );
        yield* stop;
        yield* harnessIdle(w.brain, THREAD);

        const cleared = yield* w.clear(THREAD);
        const left = yield* queuedTexts(w.brain, THREAD);
        const nothingHeld = yield* w.message(THREAD, { continue: true });

        expect({
          held,
          steerHeld: answer(steerHeld),
          resumed: resumed.status,
          afterResume,
          resumeSaw: model.requests[1],
          cleared: [cleared.status, fieldOf(cleared.body, "removed")],
          left,
          nothingHeld: answer(nothingHeld),
          neverSent: second.requests.every(
            (texts) => !texts.includes("held c") && !texts.includes("held d")
          ),
        }).toStrictEqual({
          held: ["held a", "held b"],
          steerHeld: [409, "queue_held"],
          resumed: 202,
          afterResume: ["first", "held a", "held b"],
          resumeSaw: ["first", "held a"],
          cleared: [200, 2],
          left: [],
          nothingHeld: [409, "nothing_to_continue"],
          neverSent: true,
        });
      }).pipe(Effect.scoped),
    QUEUE_E2E_LIMIT
  );
});
