import { CommandId } from "@cairn/protocol/Ids";
import type { DispatchResult } from "@cairn/protocol/ShellCommands";
import {
  Array as Arr,
  Clock,
  Context,
  Data,
  DateTime,
  Effect,
  Layer,
  Option,
  Random,
  Result,
  Schema,
  Semaphore,
} from "effect";
import { SqlClient } from "effect/sql";

import { Projects } from "../projects/Projects.ts";
import { CommandReceipts } from "./CommandReceipts.ts";
import { EventStore } from "./EventStore.ts";
import type { StoredShellEvent } from "./EventStore.ts";
import {
  commandAggregate,
  commandTargets,
  planShellCommand,
  ServerShellCommand,
} from "./ShellCommands.ts";
import type { ShellCommandRejection } from "./ShellCommands.ts";
import { shellStoreFailure } from "./ShellStoreError.ts";
import type { ShellStoreError } from "./ShellStoreError.ts";
import { ThreadRows } from "./ThreadRows.ts";

const encodeCommand = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(ServerShellCommand))
);

type Outcome = Data.TaggedEnum<{
  Committed: { readonly events: Arr.NonEmptyReadonlyArray<StoredShellEvent> };
  Answered: {
    readonly sequence: number;
    readonly rejection: Option.Option<ShellCommandRejection>;
  };
}>;

const Outcome = Data.taggedEnum<Outcome>();

const hex = (value: number, width: number) =>
  value.toString(16).padStart(width, "0");

export class EventSink extends Context.Service<
  EventSink,
  {
    commitCommand(
      command: ServerShellCommand
    ): Effect.Effect<DispatchResult, ShellCommandRejection | ShellStoreError>;
    readonly mintCommandId: Effect.Effect<CommandId>;
  }
>()("cairn/server/shell/EventSink") {
  static readonly layerNoDeps = Layer.effect(
    EventSink,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const eventStore = yield* EventStore;
      const receipts = yield* CommandReceipts;
      const projects = yield* Projects;
      const threads = yield* ThreadRows;

      const publishLane = yield* Semaphore.make(1);

      const commitThenPublish = <A, E, R>(
        transaction: Effect.Effect<A, E, R>,
        publish: (committed: A) => Effect.Effect<void>
      ) =>
        Effect.suspend(() => {
          let holdsLane = false;

          const takeLane = publishLane.take(1).pipe(
            Effect.andThen(
              Effect.sync(() => {
                holdsLane = true;
              })
            ),
            Effect.uninterruptible
          );

          return sql
            .withTransaction(Effect.tap(transaction, () => takeLane))
            .pipe(
              Effect.tap(publish),
              Effect.ensuring(
                Effect.suspend(() =>
                  holdsLane ? publishLane.release(1) : Effect.void
                )
              )
            );
        });

      const loadState = Effect.fnUntraced(function* (
        command: ServerShellCommand,
        now: DateTime.Utc
      ) {
        const targets = commandTargets(command);

        const workspaceOwner = Option.isSome(targets.workspaceRoot)
          ? yield* projects.activeByWorkspaceRoot(targets.workspaceRoot.value)
          : Option.none();

        const thread = Option.isSome(targets.threadId)
          ? yield* threads.get(targets.threadId.value)
          : Option.none();

        const projectId = Option.orElse(targets.projectId, () =>
          targets.threadProject
            ? Option.map(thread, (row) => row.shell.projectId)
            : Option.none()
        );

        const project = Option.isSome(projectId)
          ? yield* projects.get(projectId.value)
          : Option.none();

        const projectThreads =
          targets.projectThreads && Option.isSome(projectId)
            ? yield* threads.listByProject(projectId.value)
            : [];

        const markedId = Option.flatMap(project, (row) =>
          targets.projectThread ? row.shell.projectThreadId : Option.none()
        );

        const projectThread = Option.isSome(markedId)
          ? yield* threads.get(markedId.value)
          : Option.none();

        return {
          now,
          project,
          workspaceOwner,
          thread,
          projectThreads,
          projectThread,
        };
      });

      const transaction = Effect.fnUntraced(function* (
        command: ServerShellCommand
      ): Effect.fn.Return<Outcome, ShellStoreError> {
        const existing = yield* receipts.find(command.commandId);

        if (Option.isSome(existing)) {
          return Outcome.Answered({
            sequence: existing.value.resultSequence,
            rejection: existing.value.rejection,
          });
        }

        const now = yield* DateTime.now;
        const state = yield* loadState(command, now);
        const plan = planShellCommand(command, state);
        const aggregate = commandAggregate(command);

        if (Result.isFailure(plan)) {
          const sequence = yield* eventStore.latestSequence;

          yield* receipts.write({
            commandId: command.commandId,
            commandType: command._tag,
            ...aggregate,
            acceptedAt: now,
            resultSequence: sequence,
            rejection: Option.some(plan.failure),
          });

          return Outcome.Answered({
            sequence,
            rejection: Option.some(plan.failure),
          });
        }

        const payloadJson = yield* encodeCommand(command).pipe(
          shellStoreFailure("EventSink.commitCommand")
        );

        const events = yield* eventStore.append({
          commandId: command.commandId,
          occurredAt: now,
          events: plan.success.events,
          payloadJson,
        });

        yield* Effect.forEach(
          plan.success.projects,
          (row) => projects.write(row),
          {
            discard: true,
          }
        );
        yield* Effect.forEach(
          plan.success.threads,
          (row) => threads.write(row),
          {
            discard: true,
          }
        );
        yield* receipts.write({
          commandId: command.commandId,
          commandType: command._tag,
          ...aggregate,
          acceptedAt: now,
          resultSequence: Arr.lastNonEmpty(events).sequence,
          rejection: Option.none(),
        });
        yield* eventStore.prune;

        return Outcome.Committed({ events });
      });

      const commitCommand = Effect.fn("EventSink.commitCommand")(function* (
        command: ServerShellCommand
      ) {
        const outcome = yield* commitThenPublish(
          transaction(command),
          Outcome.$match({
            Committed: ({ events }) => eventStore.publish(events),
            Answered: () => Effect.void,
          })
        ).pipe(
          Effect.catchTag("SqlError", (cause) =>
            shellStoreFailure("EventSink.commitCommand")(Effect.fail(cause))
          )
        );

        return yield* Outcome.$match(outcome, {
          Committed: ({ events }) =>
            Effect.succeed({ sequence: Arr.lastNonEmpty(events).sequence }),
          Answered: ({ sequence, rejection }) =>
            Option.match(rejection, {
              onNone: () => Effect.succeed({ sequence }),
              onSome: Effect.fail,
            }),
        });
      });

      const mintCommandId = Effect.gen(function* () {
        const millis = yield* Clock.currentTimeMillis;

        const random = yield* Effect.forEach([0, 1, 2, 3, 4], () =>
          Random.nextIntBetween(0, 0xff_ff)
        );

        const [a = 0, b = 0, c = 0, d = 0, e = 0] = random;
        const time = hex(millis, 12);

        const uuid = [
          time.slice(0, 8),
          time.slice(8, 12),
          hex(0x70_00 + (a % 0x10_00), 4),
          hex(0x80_00 + (b % 0x40_00), 4),
          hex(c, 4) + hex(d, 4) + hex(e, 4),
        ].join("-");

        return CommandId.make(uuid);
      });

      return EventSink.of({ commitCommand, mintCommandId });
    })
  );

  static readonly layer = EventSink.layerNoDeps.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        EventStore.layerNoDeps,
        CommandReceipts.layerNoDeps,
        Projects.layerNoDeps,
        ThreadRows.layerNoDeps
      )
    )
  );
}
