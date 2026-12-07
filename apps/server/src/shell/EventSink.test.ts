import {
  ProjectCreate,
  ProjectDelete,
  ThreadArchive,
  ThreadMarkUnread,
  ThreadRename,
  ThreadUnarchive,
  ThreadVisit,
} from "@cairn/protocol/ShellCommands";
import { assert, describe, it } from "@effect/vitest";
import { Clock, DateTime, Duration, Effect, Option } from "effect";
import type { Scope, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";

import { testLimit } from "../EventuallyTestKit.ts";
import { EventSink } from "./EventSink.ts";
import {
  COMMAND_RECEIPT_RETENTION,
  EventStore,
  SHELL_EVENT_RETENTION,
} from "./EventStore.ts";
import {
  emptyActivityPatch,
  ThreadActivityUpdate,
  ThreadCreate,
} from "./ShellCommands.ts";
import type { ServerShellCommand } from "./ShellCommands.ts";
import { ShellSnapshot } from "./ShellSnapshot.ts";
import {
  createProject,
  createThread,
  ShellTestLayer,
  testCommandId,
  testThreadId,
} from "./ShellTestKit.ts";
import { ThreadRows } from "./ThreadRows.ts";

const run = <A, E>(
  body: Effect.Effect<A, E, Layer.Success<typeof ShellTestLayer> | Scope.Scope>
) => body.pipe(Effect.scoped, Effect.provide(ShellTestLayer));

let commandCount = 0;

const nextCommandId = () => {
  commandCount += 1;

  return testCommandId(commandCount);
};

const commit = Effect.fnUntraced(function* (command: ServerShellCommand) {
  const sink = yield* EventSink;

  return yield* sink.commitCommand(command);
});

const refusal = (command: ServerShellCommand) =>
  Effect.flip(commit(command)).pipe(Effect.map((error) => error._tag));

const thread = Effect.fnUntraced(function* (n: number) {
  const row = yield* (yield* ThreadRows).get(testThreadId(n));

  assert.isTrue(Option.isSome(row));

  return Option.getOrThrow(row).shell;
});

const seed = Effect.gen(function* () {
  const { projectId, command } = createProject(1);

  yield* commit(command);
  yield* commit(createThread(projectId, 1));

  return projectId;
});

const threadId = testThreadId(1);

const rename = (title: string) =>
  ThreadRename.make({ commandId: nextCommandId(), threadId, title });

describe("project commands", () => {
  it.effect(
    "keeps one live project per folder and names it after the folder",
    () =>
      run(
        Effect.gen(function* () {
          yield* commit(
            ProjectCreate.make({
              commandId: nextCommandId(),
              workspaceRoot: "/srv/projects/cairn/",
              title: Option.none(),
            })
          );

          const snapshot = yield* (yield* ShellSnapshot).load;

          assert.deepStrictEqual(
            snapshot.projects.map((project) => [
              project.title,
              project.workspaceRoot,
            ]),
            [["cairn", "/srv/projects/cairn"]]
          );
          assert.strictEqual(
            yield* refusal(
              ProjectCreate.make({
                commandId: nextCommandId(),
                workspaceRoot: "/srv/projects/cairn",
                title: Option.some("Again"),
              })
            ),
            "ProjectWorkspaceConflictError"
          );
          assert.strictEqual(
            yield* refusal(
              ProjectCreate.make({
                commandId: nextCommandId(),
                workspaceRoot: "projects/../etc",
                title: Option.none(),
              })
            ),
            "ShellCommandInvalid"
          );
        })
      )
  );

  it.effect("deletes a project with its threads, in one commit", () =>
    run(
      Effect.gen(function* () {
        const projectId = yield* seed;
        yield* commit(createThread(projectId, 2));

        const result = yield* commit(
          ProjectDelete.make({ commandId: nextCommandId(), projectId })
        );

        const snapshot = yield* (yield* ShellSnapshot).load;

        assert.strictEqual(result.sequence, 6);
        assert.deepStrictEqual(snapshot.projects, []);
        assert.deepStrictEqual(snapshot.threads, []);
        assert.strictEqual(
          yield* refusal(createThread(projectId, 3)),
          "ShellTargetNotFound"
        );
      })
    )
  );
});

describe("thread commands", () => {
  it.effect(
    "moves the visit time only forward, without touching updatedAt",
    () =>
      run(
        Effect.gen(function* () {
          yield* seed;
          const created = yield* thread(1);

          yield* TestClock.adjust(Duration.seconds(10));
          yield* commit(
            ThreadVisit.make({
              commandId: nextCommandId(),
              threadId,
              at: DateTime.makeUnsafe(5000),
            })
          );
          yield* commit(
            ThreadVisit.make({
              commandId: nextCommandId(),
              threadId,
              at: DateTime.makeUnsafe(1000),
            })
          );

          const visited = yield* thread(1);

          assert.deepStrictEqual(
            visited.lastVisitedAt,
            Option.some(DateTime.makeUnsafe(5000))
          );
          assert.deepStrictEqual(visited.updatedAt, created.updatedAt);
        })
      )
  );

  it.effect(
    "marks a finished run unread, and refuses with no finished run",
    () =>
      run(
        Effect.gen(function* () {
          yield* seed;

          assert.strictEqual(
            yield* refusal(
              ThreadMarkUnread.make({ commandId: nextCommandId(), threadId })
            ),
            "ShellCommandConflict"
          );

          yield* commit(
            ThreadActivityUpdate.make({
              commandId: nextCommandId(),
              threadId,
              patch: {
                ...emptyActivityPatch,
                latestRunCompletedAt: Option.some(
                  Option.some(DateTime.makeUnsafe(9000))
                ),
              },
            })
          );
          yield* commit(
            ThreadMarkUnread.make({ commandId: nextCommandId(), threadId })
          );

          assert.deepStrictEqual(
            (yield* thread(1)).lastVisitedAt,
            Option.some(DateTime.makeUnsafe(8999))
          );
        })
      )
  );

  it.effect(
    "loads a row stored with shelf fields, and a later write leaves its snooze columns alone",
    () =>
      run(
        Effect.gen(function* () {
          yield* seed;
          const sql = yield* SqlClient.SqlClient;

          yield* sql`
            UPDATE threads SET
              shell_json = json_set(
                shell_json,
                '$.settledOverride', 'settled',
                '$.settledAt', '2026-10-20T08:00:00.000Z',
                '$.snoozedUntil', '2026-10-21T08:00:00.000Z',
                '$.snoozedAt', '2026-10-20T08:00:00.000Z',
                '$.pinnedAt', '2026-10-20T08:00:00.000Z',
                '$.pinOrderKey', 'a0'
              ),
              snoozed_until = 1761033600000,
              last_snooze_wake_at = 1760947200000
            WHERE id = ${threadId}
          `;

          assert.strictEqual((yield* thread(1)).title, "Thread 1");
          assert.strictEqual(
            (yield* (yield* ShellSnapshot).load).threads.length,
            1
          );

          yield* commit(rename("After the shelf"));

          assert.strictEqual((yield* thread(1)).title, "After the shelf");
          assert.deepStrictEqual(
            yield* sql`
              SELECT snoozed_until, last_snooze_wake_at FROM threads WHERE id = ${threadId}
            `,
            [
              {
                snoozed_until: 1_761_033_600_000,
                last_snooze_wake_at: 1_760_947_200_000,
              },
            ]
          );
        })
      )
  );

  it.effect("takes an archived thread out of the shell and back", () =>
    run(
      Effect.gen(function* () {
        yield* seed;
        const snapshots = yield* ShellSnapshot;

        yield* commit(
          ThreadArchive.make({ commandId: nextCommandId(), threadId })
        );
        assert.deepStrictEqual((yield* snapshots.load).threads, []);

        yield* commit(
          ThreadUnarchive.make({ commandId: nextCommandId(), threadId })
        );
        assert.strictEqual((yield* snapshots.load).threads.length, 1);
      })
    )
  );
});

const tally = (working: number, asking: number) =>
  ThreadActivityUpdate.make({
    commandId: nextCommandId(),
    threadId,
    patch: {
      ...emptyActivityPatch,
      subagents: Option.some({ working, asking, settled: 0, failed: 0 }),
    },
  });

describe("subagent rows", () => {
  const seedChild = Effect.gen(function* () {
    const projectId = yield* seed;

    yield* commit(
      ThreadCreate.make({
        ...createThread(projectId, 2),
        lineage: Option.some({
          parentThreadId: threadId,
          relationshipToParent: "subagent",
          rootThreadId: threadId,
        }),
      })
    );
  });

  it.effect(
    "refuses to archive a subagent's own row: its parent's row holds it",
    () =>
      run(
        Effect.gen(function* () {
          yield* seedChild;

          assert.strictEqual(
            yield* refusal(
              ThreadArchive.make({
                commandId: nextCommandId(),
                threadId: testThreadId(2),
              })
            ),
            "ShellCommandInvalid"
          );
          assert.isTrue(Option.isNone((yield* thread(2)).archivedAt));
        })
      )
  );

  it.effect("a tally moves no `updatedAt`", () =>
    run(
      Effect.gen(function* () {
        yield* seedChild;

        const before = yield* thread(1);

        yield* TestClock.adjust(Duration.seconds(1));
        yield* commit(tally(1, 0));

        const after = yield* thread(1);

        assert.deepStrictEqual(
          [after.subagents.working, after.updatedAt],
          [1, before.updatedAt]
        );
      })
    )
  );
});

describe("the event log", () => {
  it.effect(
    "keeps the newest 5,000 events",
    () =>
      run(
        Effect.gen(function* () {
          yield* seed;
          const events = yield* EventStore;

          for (let n = 1; n <= SHELL_EVENT_RETENTION + 10; n += 1) {
            yield* commit(
              ThreadVisit.make({
                commandId: nextCommandId(),
                threadId,
                at: DateTime.makeUnsafe(n),
              })
            );
          }

          const latest = yield* events.latestSequence;
          const floor = yield* events.earliestRetainedSequence;

          assert.strictEqual(latest, SHELL_EVENT_RETENTION + 12);
          assert.deepStrictEqual(
            floor,
            Option.some(latest - SHELL_EVENT_RETENTION + 1)
          );
        })
      ),
    { timeout: testLimit(60_000) }
  );

  it.effect(
    "answers a command resent after 5,000 newer events with its first answer",
    () =>
      run(
        Effect.gen(function* () {
          yield* seed;

          const renamed = rename("First title");

          const first = yield* commit(renamed);

          yield* commit(rename("Second title"));

          for (let n = 1; n <= SHELL_EVENT_RETENTION + 1; n += 1) {
            yield* commit(
              ThreadVisit.make({
                commandId: nextCommandId(),
                threadId,
                at: DateTime.makeUnsafe(n),
              })
            );
          }

          const resent = yield* commit(renamed);

          assert.strictEqual(resent.sequence, first.sequence);
          assert.strictEqual((yield* thread(1)).title, "Second title");
        })
      ),
    { timeout: testLimit(60_000) }
  );

  it.effect("forgets a receipt once it is older than the retention", () =>
    run(
      Effect.gen(function* () {
        yield* seed;

        const renamed = rename("First title");

        const first = yield* commit(renamed);

        yield* TestClock.adjust(COMMAND_RECEIPT_RETENTION);
        yield* commit(rename("Second title"));
        assert.strictEqual((yield* commit(renamed)).sequence, first.sequence);

        yield* TestClock.adjust(Duration.millis(1));
        yield* commit(rename("Third title"));

        assert.isAbove((yield* commit(renamed)).sequence, first.sequence);
      })
    )
  );

  it.effect(
    "forgets an old receipt behind receipts stamped by a clock that ran ahead",
    () =>
      run(
        Effect.gen(function* () {
          yield* seed;

          const start = yield* Clock.currentTimeMillis;

          yield* TestClock.setTime(
            start + Duration.toMillis(Duration.days(365))
          );

          for (let n = 1; n <= 150; n += 1) {
            yield* commit(
              ThreadVisit.make({
                commandId: nextCommandId(),
                threadId,
                at: DateTime.makeUnsafe(n),
              })
            );
          }

          yield* TestClock.setTime(start);

          const renamed = rename("First title");

          const first = yield* commit(renamed);

          yield* TestClock.adjust(
            Duration.sum(COMMAND_RECEIPT_RETENTION, Duration.millis(1))
          );
          yield* commit(rename("Second title"));
          yield* commit(rename("Third title"));

          assert.isAbove((yield* commit(renamed)).sequence, first.sequence);
        })
      ),
    { timeout: testLimit(60_000) }
  );
});
