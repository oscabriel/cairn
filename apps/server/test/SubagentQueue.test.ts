import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AddProject, Project } from "@cairn/domain/aggregates/Project";
import {
  RecordRunState,
  RequestLaunch,
  RequestStop,
  SetPermissions,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { ProjectId, RunId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import type { TurnInputKind } from "@cairn/domain/Ports";
import type { SubagentSendMode } from "@cairn/domain/SubagentTools";
import { BriefText, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { PermissionMode, Workspace } from "@cairn/domain/Types";
import { PiDurableError } from "@cairn/harness/pi/Durable";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import type {
  QueuedMessage,
  SubagentQueueCommand,
} from "@cairn/harness/tools/SubagentQueue";
import { SubagentOperations } from "@cairn/harness/tools/SubagentTools";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
} from "effect";

import { brainServer } from "../src/BrainServer.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { HarnessAccess } from "../src/rim/HarnessAccess.ts";
import {
  queuedOwnerOf,
  SubagentOperationsLive,
} from "../src/rim/SubagentOperationsLive.ts";
import { eventually, FAUX_MODEL } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const QUEUE_LIMIT = testLimit(120_000);

const PROJECT = ProjectId.make("p-queue");

const PARENT = ThreadId.make("t-queue-parent");

const OTHER = ThreadId.make("t-queue-other");

const CHILD = ThreadId.make("subagent-queue-child");

const BRIEF = "Read README and say what it holds.";

const ROUTED_ANSWERS = 80;

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

interface World {
  readonly access: DomainAccess["Service"];
  readonly pi: PiHarness["Service"];
  readonly childSteps: Array<FauxResponseStep>;
  readonly ops: SubagentOperations["Service"];
}

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const textOf = (message: Message): string => {
  if (message.role !== "user") {
    return "";
  }

  if (Predicate.isString(message.content)) {
    return message.content;
  }

  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
};

const childFirst =
  (childSteps: Array<FauxResponseStep>): FauxResponseStep =>
  async (context, options, state, model) => {
    const brief = context.messages.find((message) => message.role === "user");

    if (brief === undefined || textOf(brief) !== BRIEF) {
      return textTurn("ok");
    }

    const step = childSteps.shift() ?? textTurn("ok");

    return Predicate.isFunction(step)
      ? await step(context, options, state, model)
      : step;
  };

const childAnswers = (world: World, steps: ReadonlyArray<FauxResponseStep>) =>
  Effect.sync(() => {
    world.childSteps.splice(0, world.childSteps.length, ...steps);
  });

type HarnessWrap = (pi: PiHarness["Service"]) => PiHarness["Service"];

const boot = Effect.fnUntraced(function* (wrap: HarnessWrap = (pi) => pi) {
  const dir = yield* tempDir("cairn-subagent-queue-");
  const faux = fauxProvider({});
  const models = createModels();
  const childSteps: Array<FauxResponseStep> = [];

  models.setProvider(faux.provider);
  faux.setResponses(
    Array.from({ length: ROUTED_ANSWERS }, () => childFirst(childSteps))
  );

  const context = yield* Layer.build(
    brainServer({
      config: Option.some(testConfigInput(path.join(dir, "brain"))),
      domainStore: "memory",
      harnessStore: "memory",
      harnessModels: Option.some(HarnessModels.layerStatic(models)),
      bridge: false,
      agentDir: Option.none(),
    })
  );
  const harnessAccess = Context.get(context, HarnessAccess);
  const ops = yield* Layer.build(
    SubagentOperationsLive.pipe(
      Layer.provide(
        Layer.succeedContext(
          Context.add(
            context,
            HarnessAccess,
            HarnessAccess.of({
              harness: Effect.map(harnessAccess.harness, wrap),
              fill: (harness) => harnessAccess.fill(harness),
            })
          )
        )
      )
    )
  ).pipe(Effect.map(Context.get(SubagentOperations)));
  const access = Context.get(context, DomainAccess);
  const root = path.join(dir, "project");

  yield* Effect.sync(() => {
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, "README"), "hello\n");
  });
  yield* access.run(
    Effect.gen(function* () {
      const projects = yield* Project;

      yield* projects
        .send(
          new AddProject({
            projectId: PROJECT,
            title: Title.make("Queue project"),
            root,
            isScratch: false,
          })
        )
        .pipe(asSystem("test"));
    })
  );

  return {
    access,
    pi: Context.get(context, PiHarness),
    childSteps,
    ops,
  } satisfies World;
});

const threadOf = (world: World, threadId: ThreadId) =>
  world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;
      const state = yield* threads.get(threadId);

      return state._tag === "Thread"
        ? Option.some<ThreadRecord>(state)
        : Option.none<ThreadRecord>();
    })
  );

const activityOf = (world: World, threadId: ThreadId) =>
  Effect.map(threadOf(world, threadId), (thread) =>
    Option.map(thread, (found) => found.run.activity)
  );

const launchTopLevel = Effect.fnUntraced(function* (
  world: World,
  threadId: ThreadId
) {
  yield* world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RequestLaunch({
            threadId,
            projectId: PROJECT,
            lineage: Option.none(),
            launch: {
              title: Option.some(Title.make(`Thread ${threadId}`)),
              model: Option.some(FAUX_MODEL),
              workspace: projectCheckout,
              modeCeiling: "full-access",
              permissions: { mode: "full-access", allow: [] },
              budget: NO_LIMIT_BUDGET,
            },
            initialPrompt: Option.none(),
            doneWhen: Option.none(),
          })
        )
        .pipe(asSystem("test"));
    })
  );
  yield* eventually(
    `${threadId} to rest after its launch`,
    threadOf(world, threadId),
    (thread) =>
      Option.exists(
        thread,
        (found) => found.launched && found.run.activity === "idle"
      )
  );
});

const markWorking = (world: World, threadId: ThreadId) =>
  world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;
      const at = yield* DateTime.now;

      yield* threads.send(
        new RecordRunState({
          threadId,
          runId: RunId.make(`run-queue-${threadId}`),
          report: { _tag: "Started", at },
        })
      );
    })
  );

const gate = () => {
  const started = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();

  return {
    response: async () => {
      started.resolve(undefined);
      await release.promise;

      return textTurn("gated answer");
    },
    started: Effect.promise(async () => {
      await started.promise;
    }),
    release: Effect.sync(() => {
      release.resolve(undefined);
    }),
  };
};

const sendAsParent = (
  world: World,
  key: string,
  message: string,
  mode: SubagentSendMode = "follow_up"
) =>
  world.ops.send({
    callerThreadId: PARENT,
    childThreadId: CHILD,
    requestId: RequestId.make(`subagent-send:${key}`),
    message: BriefText.make(message),
    mode,
    freshContext: false,
    model: Option.none(),
    outputSchema: Option.none(),
  });

const submitTo = (
  world: World,
  threadId: ThreadId,
  requestId: string,
  text: string,
  inputKind: TurnInputKind
) =>
  Effect.map(
    world.pi.submitTurn({
      threadId,
      requestId: RequestId.make(requestId),
      kind: "follow_up",
      inputKind,
      text: Option.some(text),
      attachments: [],
    }),
    (submitted) => Option.getOrThrow(submitted.submissionId)
  );

const queueAs = (
  world: World,
  command: SubagentQueueCommand,
  callerThreadId: ThreadId = PARENT
) => world.ops.queue({ callerThreadId, childThreadId: CHILD, command });

const shown = (queue: ReadonlyArray<QueuedMessage>) =>
  queue.map((message) => `${message.owner}/${message.mode}: ${message.text}`);

const itemOf = (queue: ReadonlyArray<QueuedMessage>, text: string): number =>
  Option.getOrThrow(
    Option.fromUndefinedOr(queue.find((message) => message.text === text))
  ).item;

const childText = (world: World) =>
  world.pi
    .readEntries(CHILD)
    .pipe(Effect.map((entries) => JSON.stringify(entries)));

const workingChildWorld = Effect.fnUntraced(function* (
  wrap: HarnessWrap = (pi) => pi,
  mode: Option.Option<PermissionMode> = Option.none()
) {
  const world = yield* boot(wrap);
  const held = gate();

  yield* launchTopLevel(world, PARENT);
  yield* launchTopLevel(world, OTHER);
  yield* childAnswers(world, [textTurn("First look done.")]);
  yield* markWorking(world, PARENT);
  yield* world.ops.spawn({
    parentThreadId: PARENT,
    childThreadId: CHILD,
    commandId: RequestId.make(`subagent-spawn:${CHILD}`),
    title: Title.make("Read the parser"),
    task: BriefText.make(BRIEF),
    model: Option.none(),
    workspace: "project",
    place: Option.none(),
    mode,
    budget: Option.none(),
    doneWhen: Option.none(),
  });
  yield* eventually(
    "the child to settle its brief",
    activityOf(world, CHILD),
    (activity) => Option.contains(activity, "idle")
  );
  yield* world.pi.waitForIdle(CHILD);
  yield* childAnswers(world, [held.response]);
  yield* sendAsParent(world, "start", "Now read it again.");
  yield* held.started;
  yield* eventually(
    "the child's run to be recorded",
    activityOf(world, CHILD),
    (activity) => Option.contains(activity, "working")
  );

  return { world, held };
});

const makeParentReadOnly = (world: World) =>
  world.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new SetPermissions({
            threadId: PARENT,
            permissions: { mode: "read-only", allow: [] },
          })
        )
        .pipe(asSystem("test"));
    })
  );

const failedTags = <A, E extends { readonly _tag: string }>(
  exit: Exit.Exit<A, E>
): ReadonlyArray<string> =>
  Exit.isFailure(exit)
    ? exit.cause.reasons.flatMap((reason) =>
        reason._tag === "Fail" ? [reason.error._tag] : []
      )
    : [];

describe("SubagentOperationsLive.queue", () => {
  it.live(
    "lists the parent's follow-ups in order beside the user's and a scheduled prompt, changes only the parent's, and the child reads what is left",
    () =>
      Effect.gen(function* () {
        const { world, held } = yield* workingChildWorld();

        yield* sendAsParent(world, "a", "Check the parser too.");
        yield* sendAsParent(world, "b", "Then check the tests.");
        yield* submitTo(
          world,
          CHILD,
          "web-user-1",
          "Also update the README.",
          "user"
        );
        yield* submitTo(
          world,
          CHILD,
          "scheduled:nightly:1",
          "Scheduled task Nightly: run the tests.",
          "scheduled"
        );

        const listed = yield* queueAs(world, { _tag: "List" });
        const first = itemOf(listed.queue, "Check the parser too.");
        const second = itemOf(listed.queue, "Then check the tests.");
        const users = itemOf(listed.queue, "Also update the README.");
        const scheduled = itemOf(
          listed.queue,
          "Scheduled task Nightly: run the tests."
        );

        const withdrawn = yield* queueAs(world, {
          _tag: "Withdraw",
          item: first,
        });
        const userAttempts = yield* Effect.forEach(
          [
            { _tag: "Withdraw", item: users },
            { _tag: "Promote", item: users },
            {
              _tag: "Edit",
              item: users,
              text: BriefText.make("Never mind the README."),
              requestId: RequestId.make("subagent-send:edit-users"),
            },
            { _tag: "Withdraw", item: scheduled },
          ] satisfies ReadonlyArray<SubagentQueueCommand>,
          (command) => queueAs(world, command)
        );
        const read = yield* queueAs(world, { _tag: "Read", item: users });
        const edited = yield* queueAs(world, {
          _tag: "Edit",
          item: second,
          text: BriefText.make("Check the lexer instead."),
          requestId: RequestId.make("subagent-send:edit-second"),
        });
        const newItem = Option.getOrThrow(edited.newItem);
        const promoted = yield* queueAs(world, {
          _tag: "Promote",
          item: newItem,
        });
        const next = gate();

        yield* childAnswers(world, [next.response]);
        yield* held.release;
        yield* next.started;

        const placed = yield* queueAs(world, {
          _tag: "Withdraw",
          item: newItem,
        });

        yield* next.release;
        yield* eventually(
          "the child to read every message left in its queue",
          childText(world),
          (text) =>
            [
              "Check the lexer instead.",
              "Also update the README.",
              "Scheduled task Nightly: run the tests.",
            ].every((message) => text.includes(message))
        );
        yield* world.pi.waitForIdle(CHILD);

        const text = yield* childText(world);
        const afterwards = yield* queueAs(world, {
          _tag: "Withdraw",
          item: newItem,
        });

        expect({
          listed: shown(listed.queue),
          working: listed.working,
          withdrawn: [withdrawn.outcome, shown(withdrawn.queue)],
          userAttempts: userAttempts.map((attempt) => [
            attempt.outcome,
            Option.map(attempt.target, (message) => message.owner),
          ]),
          read: [read.outcome, Option.map(read.target, (one) => one.text)],
          edited: [edited.outcome, shown(edited.queue), newItem > scheduled],
          promoted: [promoted.outcome, shown(promoted.queue)],
          seen: {
            withdrawn: text.includes("Check the parser too."),
            replaced: text.includes("Then check the tests."),
            kept: text.includes("Never mind the README."),
          },
          placed: placed.outcome,
          afterwards: afterwards.outcome,
        }).toStrictEqual({
          listed: [
            "parent/followUp: Check the parser too.",
            "parent/followUp: Then check the tests.",
            "user/followUp: Also update the README.",
            "brain/followUp: Scheduled task Nightly: run the tests.",
          ],
          working: true,
          withdrawn: [
            "withdrawn",
            [
              "parent/followUp: Then check the tests.",
              "user/followUp: Also update the README.",
              "brain/followUp: Scheduled task Nightly: run the tests.",
            ],
          ],
          userAttempts: [
            ["not_yours", Option.some("user")],
            ["not_yours", Option.some("user")],
            ["not_yours", Option.some("user")],
            ["not_yours", Option.some("brain")],
          ],
          read: ["read", Option.some("Also update the README.")],
          edited: [
            "edited",
            [
              "user/followUp: Also update the README.",
              "brain/followUp: Scheduled task Nightly: run the tests.",
              "parent/followUp: Check the lexer instead.",
            ],
            true,
          ],
          promoted: [
            "promoted",
            [
              "user/followUp: Also update the README.",
              "brain/followUp: Scheduled task Nightly: run the tests.",
              "parent/steer: Check the lexer instead.",
            ],
          ],
          seen: { withdrawn: false, replaced: false, kept: false },
          placed: "already_placed",
          afterwards: "settled",
        });
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.live(
    "answers an unknown number and another thread's submission as not found, and refuses a thread that is not the child's parent",
    () =>
      Effect.gen(function* () {
        const { world, held } = yield* workingChildWorld();
        const elsewhere = yield* submitTo(
          world,
          OTHER,
          "web-user-other",
          "Hello other.",
          "user"
        );
        const unknown = yield* queueAs(world, {
          _tag: "Withdraw",
          item: 9999,
        });
        const foreign = yield* queueAs(world, {
          _tag: "Promote",
          item: elsewhere,
        });
        const unread = yield* queueAs(world, { _tag: "Read", item: elsewhere });
        const stranger = yield* Effect.exit(
          queueAs(world, { _tag: "List" }, OTHER)
        );

        yield* held.release;

        expect({
          unknown: unknown.outcome,
          foreign: foreign.outcome,
          unread: unread.outcome,
          stranger: Exit.isFailure(stranger)
            ? stranger.cause.reasons.flatMap((reason) =>
                reason._tag === "Fail" ? [reason.error._tag] : []
              )
            : [],
        }).toStrictEqual({
          unknown: "not_found",
          foreign: "not_found",
          unread: "not_found",
          stranger: ["NotYourSubagent"],
        });
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.live(
    "after a stop the parent's queued messages are gone and the user's held ones are listed but never the parent's to change",
    () =>
      Effect.gen(function* () {
        const { world, held } = yield* workingChildWorld();

        yield* sendAsParent(world, "a", "Check the parser too.");
        yield* submitTo(
          world,
          CHILD,
          "web-user-1",
          "Also update the README.",
          "user"
        );

        const before = yield* queueAs(world, { _tag: "List" });
        const parents = itemOf(before.queue, "Check the parser too.");
        const users = itemOf(before.queue, "Also update the README.");

        yield* world.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads
              .send(new RequestStop({ threadId: CHILD, subagents: "stop" }))
              .pipe(asSystem("test"));
          })
        );
        yield* held.release;
        yield* eventually(
          "the child to stop",
          activityOf(world, CHILD),
          (activity) => Option.contains(activity, "stopped")
        );
        yield* world.pi.waitForIdle(CHILD);

        const after = yield* queueAs(world, { _tag: "List" });
        const parentsGone = yield* queueAs(world, {
          _tag: "Promote",
          item: parents,
        });
        const usersHeld = yield* queueAs(world, {
          _tag: "Promote",
          item: users,
        });

        expect({
          after: [after.outcome, after.working, shown(after.queue)],
          parentsGone: parentsGone.outcome,
          usersHeld: usersHeld.outcome,
        }).toStrictEqual({
          after: ["listed", false, ["user/followUp: Also update the README."]],
          parentsGone: "settled",
          usersHeld: "not_yours",
        });
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.live(
    "edits a queued steer into a steer with the new text, and the child reads only the new text",
    () =>
      Effect.gen(function* () {
        const { world, held } = yield* workingChildWorld();

        yield* sendAsParent(
          world,
          "steer",
          "Stop and check the parser.",
          "steer"
        );
        yield* sendAsParent(world, "after", "Then check the tests.");

        const listed = yield* queueAs(world, { _tag: "List" });
        const edited = yield* queueAs(world, {
          _tag: "Edit",
          item: itemOf(listed.queue, "Stop and check the parser."),
          text: BriefText.make("Stop and check the lexer."),
          requestId: RequestId.make("subagent-send:edit-steer"),
        });

        yield* held.release;
        yield* eventually(
          "the child to read the edited steer and the follow-up",
          childText(world),
          (text) =>
            ["Stop and check the lexer.", "Then check the tests."].every(
              (message) => text.includes(message)
            )
        );
        yield* world.pi.waitForIdle(CHILD);

        const text = yield* childText(world);

        expect({
          listed: shown(listed.queue),
          edited: [edited.outcome, shown(edited.queue)],
          oldSeen: text.includes("Stop and check the parser."),
        }).toStrictEqual({
          listed: [
            "parent/steer: Stop and check the parser.",
            "parent/followUp: Then check the tests.",
          ],
          edited: [
            "edited",
            [
              "parent/followUp: Then check the tests.",
              "parent/steer: Stop and check the lexer.",
            ],
          ],
          oldSeen: false,
        });
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.live(
    "answers edit_unsent when the new text cannot be queued after the old message was withdrawn",
    () =>
      Effect.gen(function* () {
        const unsendable = RequestId.make("subagent-send:edit-unsendable");
        const { world, held } = yield* workingChildWorld((pi) => ({
          ...pi,
          submitAsBrain: (request) =>
            request.requestId === unsendable
              ? Effect.fail(
                  new PiDurableError({
                    operation: "submit",
                    message: "the harness refused this test's submission",
                    cause: "test",
                  })
                )
              : pi.submitAsBrain(request),
        }));

        yield* sendAsParent(world, "a", "Check the parser too.");
        yield* submitTo(
          world,
          CHILD,
          "web-user-1",
          "Also update the README.",
          "user"
        );

        const listed = yield* queueAs(world, { _tag: "List" });
        const edited = yield* queueAs(world, {
          _tag: "Edit",
          item: itemOf(listed.queue, "Check the parser too."),
          text: BriefText.make("Check the lexer instead."),
          requestId: unsendable,
        });

        yield* held.release;

        expect({
          outcome: edited.outcome,
          queue: shown(edited.queue),
          newItem: edited.newItem,
        }).toStrictEqual({
          outcome: "edit_unsent",
          queue: ["user/followUp: Also update the README."],
          newItem: Option.none(),
        });
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it("counts a note and an input with no request id as not the parent's", () => {
    const row = {
      submissionId: 3,
      requestId: Option.none(),
      mode: "followUp" as const,
      text: "A note.",
      attachments: [],
    };

    expect([
      queuedOwnerOf({ ...row, from: "note" }, Option.some("subagent-send:k")),
      queuedOwnerOf({ ...row, from: "brain" }, Option.none()),
      queuedOwnerOf({ ...row, from: "brain" }, Option.some("subagent-send:k")),
      queuedOwnerOf({ ...row, from: "user" }, Option.some("subagent-send:k")),
    ]).toStrictEqual(["note", "brain", "parent", "user"]);
  });

  it.live(
    "refuses a read-only parent's edit or promotion of a wider child's message, and still lets it read or withdraw one",
    () =>
      Effect.gen(function* () {
        const { world, held } = yield* workingChildWorld();

        yield* sendAsParent(world, "a", "Check the parser too.");
        yield* sendAsParent(world, "b", "Then check the tests.");

        const listed = yield* queueAs(world, { _tag: "List" });
        const first = itemOf(listed.queue, "Check the parser too.");
        const second = itemOf(listed.queue, "Then check the tests.");

        yield* makeParentReadOnly(world);

        const edit = yield* Effect.exit(
          queueAs(world, {
            _tag: "Edit",
            item: second,
            text: BriefText.make("Rewrite the parser."),
            requestId: RequestId.make("subagent-send:edit-read-only"),
          })
        );
        const promote = yield* Effect.exit(
          queueAs(world, { _tag: "Promote", item: second })
        );
        const read = yield* queueAs(world, { _tag: "Read", item: second });
        const withdrawn = yield* queueAs(world, {
          _tag: "Withdraw",
          item: first,
        });

        yield* held.release;

        expect({
          edit: failedTags(edit),
          promote: failedTags(promote),
          read: read.outcome,
          withdrawn: [withdrawn.outcome, shown(withdrawn.queue)],
        }).toStrictEqual({
          edit: ["ReadOnlyCallerRefused"],
          promote: ["ReadOnlyCallerRefused"],
          read: "read",
          withdrawn: ["withdrawn", ["parent/followUp: Then check the tests."]],
        });
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.live(
    "lets a read-only parent edit and promote a message queued for its investigation",
    () =>
      Effect.gen(function* () {
        const { world, held } = yield* workingChildWorld(
          (pi) => pi,
          Option.some("read-only")
        );

        yield* sendAsParent(world, "a", "Check the parser too.");
        yield* makeParentReadOnly(world);

        const listed = yield* queueAs(world, { _tag: "List" });
        const edited = yield* queueAs(world, {
          _tag: "Edit",
          item: itemOf(listed.queue, "Check the parser too."),
          text: BriefText.make("Check the lexer instead."),
          requestId: RequestId.make("subagent-send:edit-investigation"),
        });
        const promoted = yield* queueAs(world, {
          _tag: "Promote",
          item: Option.getOrThrow(edited.newItem),
        });

        yield* held.release;

        expect({
          edited: [edited.outcome, shown(edited.queue)],
          promoted: [promoted.outcome, shown(promoted.queue)],
        }).toStrictEqual({
          edited: ["edited", ["parent/followUp: Check the lexer instead."]],
          promoted: ["promoted", ["parent/steer: Check the lexer instead."]],
        });
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );
});
