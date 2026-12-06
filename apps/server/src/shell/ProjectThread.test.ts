import { ProjectId } from "@cairn/protocol/Ids";
import type { ThreadId } from "@cairn/protocol/Ids";
import {
  ThreadArchive,
  ThreadClear,
  ThreadDelete,
  ThreadRename,
  ThreadUnarchive,
} from "@cairn/protocol/ShellCommands";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Stream } from "effect";

import { Projects } from "../projects/Projects.ts";
import { EventSink } from "./EventSink.ts";
import { EventStore } from "./EventStore.ts";
import { ProjectRegister } from "./ShellCommands.ts";
import type { ServerShellCommand } from "./ShellCommands.ts";
import {
  createProject,
  createThread,
  ShellTestLayer,
  testCommandId,
  testThreadId,
} from "./ShellTestKit.ts";
import { ThreadRows } from "./ThreadRows.ts";

const projectThread = (
  projectId: ProjectId,
  n: number,
  replaces: Option.Option<ThreadId> = Option.none()
) => ({ ...createThread(projectId, n), projectThread: { replaces } });

const subagent = (
  projectId: ProjectId,
  n: number,
  parent: ThreadId,
  root: ThreadId
) => ({
  ...createThread(projectId, n),
  lineage: Option.some({
    parentThreadId: parent,
    relationshipToParent: "subagent" as const,
    rootThreadId: root,
  }),
});

const unarchive = (n: number, threadId: ThreadId) =>
  ThreadUnarchive.make({ commandId: testCommandId(n), threadId });

const commit = (command: ServerShellCommand) =>
  EventSink.use((sink) => sink.commitCommand(command));

const refusal = (command: ServerShellCommand) =>
  commit(command).pipe(Effect.flip);

const eventsSince = Effect.fn("test.eventsSince")(function* (before: number) {
  const store = yield* EventStore;
  const latest = yield* store.latestSequence;

  return yield* store
    .readRange({ afterSequence: before, throughSequence: latest })
    .pipe(Stream.runCollect);
});

const markOf = Effect.fn("test.markOf")(function* (projectId: ProjectId) {
  const project = yield* (yield* Projects).get(projectId);

  return Option.flatMap(project, (row) => row.shell.projectThreadId);
});

const rowOf = Effect.fn("test.rowOf")(function* (threadId: ThreadId) {
  const row = yield* (yield* ThreadRows).get(threadId);

  assert.isTrue(Option.isSome(row), `thread ${threadId} has a row`);

  return Option.getOrThrow(row);
});

const liveTopLevel = Effect.fn("test.liveTopLevel")(function* (
  projectId: ProjectId
) {
  const rows = yield* (yield* ThreadRows).listByProject(projectId);

  return rows
    .filter(
      (row) =>
        Option.isNone(row.shell.archivedAt) && Option.isNone(row.shell.lineage)
    )
    .map((row) => row.shell.id);
});

const withProject = <A, E, R>(
  body: (projectId: ProjectId) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    const { projectId, command } = createProject(1);

    yield* commit(command);

    return yield* body(projectId);
  }).pipe(Effect.provide(ShellTestLayer));

describe("the project thread", () => {
  it.effect("the first top-level thread of a folder project is marked", () =>
    withProject((projectId) =>
      Effect.gen(function* () {
        const before = yield* (yield* EventStore).latestSequence;

        yield* commit(projectThread(projectId, 1));

        assert.deepStrictEqual(
          yield* markOf(projectId),
          Option.some(testThreadId(1))
        );

        const events = yield* eventsSince(before);

        assert.deepStrictEqual(
          events.map((event) => [event.type, event.aggregateId]),
          [
            ["thread.created", testThreadId(1)],
            ["project.updated", projectId],
          ]
        );
      })
    )
  );

  it.effect(
    "a refresh archives the old project thread and moves the mark in one commit",
    () =>
      withProject((projectId) =>
        Effect.gen(function* () {
          yield* commit(projectThread(projectId, 1));

          const before = yield* (yield* EventStore).latestSequence;

          const result = yield* commit(
            projectThread(projectId, 2, Option.some(testThreadId(1)))
          );

          const events = yield* eventsSince(before);

          assert.deepStrictEqual(
            events.map((event) => [event.type, event.aggregateId]),
            [
              ["thread.created", testThreadId(2)],
              ["thread.archived", testThreadId(1)],
              ["project.updated", projectId],
            ]
          );
          assert.deepStrictEqual(
            new Set(events.map((event) => event.commandId)),
            new Set([createThread(projectId, 2).commandId])
          );
          assert.strictEqual(result.sequence, events.at(-1)?.sequence);
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(2))
          );
          assert.isTrue(
            Option.isSome((yield* rowOf(testThreadId(1))).shell.archivedAt)
          );
          assert.deepStrictEqual(yield* liveTopLevel(projectId), [
            testThreadId(2),
          ]);
        })
      )
  );

  it.effect(
    "a refresh resent changes nothing: the second commit answers with the first",
    () =>
      withProject((projectId) =>
        Effect.gen(function* () {
          yield* commit(projectThread(projectId, 1));

          const refresh = projectThread(
            projectId,
            2,
            Option.some(testThreadId(1))
          );

          const first = yield* commit(refresh);
          const again = yield* commit(refresh);

          assert.strictEqual(again.sequence, first.sequence);
          assert.strictEqual(
            yield* (yield* EventStore).latestSequence,
            first.sequence
          );
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(2))
          );
          assert.deepStrictEqual(yield* liveTopLevel(projectId), [
            testThreadId(2),
          ]);
        })
      )
  );

  it.effect(
    "a new top-level thread that names nothing to replace is refused while a project thread is live (ADR 0048)",
    () =>
      withProject((projectId) =>
        Effect.gen(function* () {
          yield* commit(projectThread(projectId, 1));

          const before = yield* (yield* EventStore).latestSequence;

          const refused = yield* refusal(projectThread(projectId, 2));

          assert.strictEqual(refused._tag, "ShellCommandInvalid");
          assert.deepStrictEqual(
            Predicate.isTagged(refused, "ShellCommandInvalid")
              ? refused.field
              : Option.none(),
            Option.some("replaces")
          );
          assert.include(refused.message, "already has a project thread");
          assert.strictEqual(yield* (yield* EventStore).latestSequence, before);
          assert.isTrue(
            Option.isNone(yield* (yield* ThreadRows).get(testThreadId(2)))
          );
          assert.isTrue(
            Option.isNone((yield* rowOf(testThreadId(1))).shell.archivedAt)
          );
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(1))
          );
        })
      )
  );

  it.effect(
    "a refresh naming a thread that is no longer the project thread is refused and changes nothing",
    () =>
      withProject((projectId) =>
        Effect.gen(function* () {
          yield* commit(projectThread(projectId, 1));
          yield* commit(
            projectThread(projectId, 2, Option.some(testThreadId(1)))
          );

          const before = yield* (yield* EventStore).latestSequence;

          const refused = yield* refusal(
            projectThread(projectId, 3, Option.some(testThreadId(1)))
          );

          assert.strictEqual(refused._tag, "ShellCommandInvalid");
          assert.deepStrictEqual(
            Predicate.isTagged(refused, "ShellCommandInvalid")
              ? refused.field
              : Option.none(),
            Option.some("replaces")
          );
          assert.strictEqual(yield* (yield* EventStore).latestSequence, before);
          assert.isTrue(
            Option.isNone(yield* (yield* ThreadRows).get(testThreadId(3)))
          );
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(2))
          );
        })
      )
  );

  it.effect(
    "subagents are created as before, leave the mark alone and are managed by the project thread",
    () =>
      withProject((projectId) =>
        Effect.gen(function* () {
          yield* commit(projectThread(projectId, 1));
          yield* commit(
            subagent(projectId, 2, testThreadId(1), testThreadId(1))
          );
          yield* commit(
            subagent(projectId, 3, testThreadId(2), testThreadId(1))
          );

          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(1))
          );

          const rows = yield* (yield* ThreadRows).listByProject(projectId);

          assert.deepStrictEqual(
            rows
              .filter((row) =>
                Option.exists(
                  row.shell.lineage,
                  (lineage) => lineage.rootThreadId === testThreadId(1)
                )
              )
              .map((row) => row.shell.id),
            [testThreadId(2), testThreadId(3)]
          );

          yield* commit(
            ThreadRename.make({
              commandId: testCommandId(10),
              threadId: testThreadId(2),
              title: "Renamed child",
            })
          );
          assert.strictEqual(
            (yield* rowOf(testThreadId(2))).shell.title,
            "Renamed child"
          );
        })
      )
  );

  it.effect("a subagent cannot take the mark", () =>
    withProject((projectId) =>
      Effect.gen(function* () {
        yield* commit(projectThread(projectId, 1));

        const refused = yield* refusal({
          ...subagent(projectId, 2, testThreadId(1), testThreadId(1)),
          projectThread: { replaces: Option.none() },
        });

        assert.strictEqual(refused._tag, "ShellCommandInvalid");
        assert.deepStrictEqual(
          yield* markOf(projectId),
          Option.some(testThreadId(1))
        );
      })
    )
  );

  it.effect(
    "archiving or deleting the project thread clears the mark; the next launch marks again without archiving",
    () =>
      withProject((projectId) =>
        Effect.gen(function* () {
          yield* commit(projectThread(projectId, 1));
          yield* commit(createThread(projectId, 9));
          yield* commit(
            ThreadArchive.make({
              commandId: testCommandId(20),
              threadId: testThreadId(9),
            })
          );
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(1))
          );

          yield* commit(
            ThreadArchive.make({
              commandId: testCommandId(21),
              threadId: testThreadId(1),
            })
          );
          assert.deepStrictEqual(yield* markOf(projectId), Option.none());

          yield* commit(projectThread(projectId, 2));
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(2))
          );

          yield* commit(
            ThreadDelete.make({
              commandId: testCommandId(22),
              threadId: testThreadId(2),
            })
          );
          assert.deepStrictEqual(yield* markOf(projectId), Option.none());

          yield* commit(
            projectThread(projectId, 3, Option.some(testThreadId(2)))
          );
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(3))
          );
          assert.deepStrictEqual(yield* liveTopLevel(projectId), [
            testThreadId(3),
          ]);
        })
      )
  );

  it.effect(
    "unarchiving a top-level thread marks it again, and is refused while another is marked",
    () =>
      withProject((projectId) =>
        Effect.gen(function* () {
          yield* commit(projectThread(projectId, 1));
          yield* commit(
            ThreadArchive.make({
              commandId: testCommandId(30),
              threadId: testThreadId(1),
            })
          );
          assert.deepStrictEqual(yield* markOf(projectId), Option.none());

          const before = yield* (yield* EventStore).latestSequence;

          yield* commit(unarchive(31, testThreadId(1)));
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(1))
          );
          assert.deepStrictEqual(
            (yield* eventsSince(before)).map((event) => [
              event.type,
              event.aggregateId,
            ]),
            [
              ["thread.unarchived", testThreadId(1)],
              ["project.updated", projectId],
            ]
          );

          yield* commit(
            projectThread(projectId, 2, Option.some(testThreadId(1)))
          );
          assert.deepStrictEqual(yield* liveTopLevel(projectId), [
            testThreadId(2),
          ]);

          const refused = yield* refusal(unarchive(32, testThreadId(1)));

          assert.strictEqual(refused._tag, "ShellCommandInvalid");
          assert.deepStrictEqual(
            Predicate.isTagged(refused, "ShellCommandInvalid")
              ? refused.field
              : Option.none(),
            Option.some("threadId")
          );
          assert.deepStrictEqual(
            yield* markOf(projectId),
            Option.some(testThreadId(2))
          );
          assert.deepStrictEqual(yield* liveTopLevel(projectId), [
            testThreadId(2),
          ]);
        })
      )
  );
});

const withScratch = <A, E, R>(
  body: (scratch: ProjectId, folder: ProjectId) => Effect.Effect<A, E, R>
) =>
  withProject((folder) =>
    Effect.gen(function* () {
      const register = ProjectRegister.make({
        commandId: testCommandId(30),
        projectId: ProjectId.make("prj_scratch_test"),
        kind: "scratch",
        title: "No project",
        workspaceRoot: "/srv/data/scratch",
        repository: Option.none(),
      });

      yield* commit(register);

      return yield* body(register.projectId, folder);
    })
  );

describe("clearing a scratch thread", () => {
  it.effect("the scratch project has no project thread", () =>
    withScratch((scratch) =>
      Effect.gen(function* () {
        const refused = yield* refusal(projectThread(scratch, 1));

        assert.strictEqual(refused._tag, "ShellCommandInvalid");
        assert.deepStrictEqual(yield* markOf(scratch), Option.none());
      })
    )
  );

  it.effect(
    "deletes the thread and its subagents' rows, and only theirs; a resend changes nothing",
    () =>
      withScratch((scratch) =>
        Effect.gen(function* () {
          yield* commit(createThread(scratch, 1));
          yield* commit(subagent(scratch, 2, testThreadId(1), testThreadId(1)));
          yield* commit(createThread(scratch, 3));
          yield* commit(subagent(scratch, 4, testThreadId(3), testThreadId(3)));

          const clear = ThreadClear.make({
            commandId: testCommandId(40),
            threadId: testThreadId(1),
          });

          const first = yield* commit(clear);
          const again = yield* commit(clear);

          assert.strictEqual(again.sequence, first.sequence);

          const rows = yield* (yield* ThreadRows).listByProject(scratch);

          assert.deepStrictEqual(
            rows.map((row) => row.shell.id),
            [testThreadId(3), testThreadId(4)]
          );
          assert.isTrue(
            Option.isSome((yield* rowOf(testThreadId(1))).deletedAt)
          );
          assert.isTrue(
            Option.isSome((yield* rowOf(testThreadId(2))).deletedAt)
          );
        })
      )
  );

  it.effect("is refused for a folder project's thread and for a subagent", () =>
    withScratch((scratch, folder) =>
      Effect.gen(function* () {
        yield* commit(projectThread(folder, 1));
        yield* commit(createThread(scratch, 2));
        yield* commit(subagent(scratch, 3, testThreadId(2), testThreadId(2)));

        for (const [n, threadId] of [
          [50, testThreadId(1)],
          [51, testThreadId(3)],
        ] as const) {
          const refused = yield* refusal(
            ThreadClear.make({ commandId: testCommandId(n), threadId })
          );

          assert.strictEqual(refused._tag, "ShellCommandInvalid");
          assert.isTrue(Option.isNone((yield* rowOf(threadId)).deletedAt));
        }
      })
    )
  );
});
