import type { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import {
  ProjectRemovedItem,
  ProjectUpdatedItem,
  ShellSnapshotItem,
  ShellSynchronizedItem,
  ThreadRemovedItem,
  ThreadShell,
  ThreadUpdatedItem,
} from "@cairn/protocol/Shell";
import type {
  ShellDelta,
  ShellStreamItem,
  SubscribeShellInput,
} from "@cairn/protocol/Shell";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Match,
  Option,
  Schema,
  Stream,
} from "effect";

import { Projects } from "../projects/Projects.ts";
import { EventStore } from "./EventStore.ts";
import type { StoredShellEvent } from "./EventStore.ts";
import {
  bufferLatestLiveStream,
  DEFAULT_LIVE_STREAM_LIMITS,
  initialItems,
} from "./LiveStreamBudget.ts";
import type {
  LiveStreamBufferError,
  LiveStreamLimits,
} from "./LiveStreamBudget.ts";
import { ShellSnapshot } from "./ShellSnapshot.ts";
import type { ShellStoreError } from "./ShellStoreError.ts";
import { isLiveThread, ThreadRows } from "./ThreadRows.ts";

export const SHELL_RESUME_MAX_GAP = 1000;

export const SHELL_REPLAY_PAYLOAD_BUDGET_BYTES = 8 * 1024 * 1024;

export const UNCHANGED_THREAD_SHELL_RESEND_MS = 5000;

const GROUP_SIZE = 512;

const GROUP_WINDOW = Duration.millis(50);

export const coalesceShellEvents = (
  events: ReadonlyArray<StoredShellEvent>
): ReadonlyArray<StoredShellEvent> => {
  const latest = new Map<string, StoredShellEvent>();

  for (const event of events) {
    latest.set(`${event.aggregateKind}:${event.aggregateId}`, event);
  }

  return [...latest.values()].toSorted(
    (left, right) => left.sequence - right.sequence
  );
};

const deltaKey = (item: ShellDelta) =>
  Match.valueTags(item, {
    ProjectUpdated: ({ project }) => `project:${project.id}`,
    ProjectRemoved: ({ projectId }) => `project:${projectId}`,
    ThreadUpdated: ({ thread }) => `thread:${thread.id}`,
    ThreadRemoved: ({ threadId }) => `thread:${threadId}`,
  });

export const bufferShellLiveStream = <E, R>(
  source: Stream.Stream<ShellDelta, E, R>,
  limits?: LiveStreamLimits
) => bufferLatestLiveStream(source, deltaKey, limits);

const sameThreadShell = Schema.toEquivalence(ThreadShell);

export const skipUnchangedThreadShells = <E, R>(
  stream: Stream.Stream<ShellDelta, E, R>
): Stream.Stream<ShellDelta, E, R> =>
  Stream.suspend(() => {
    const lastSent = new Map<
      ThreadId,
      { readonly thread: ThreadShell; readonly sentAt: number }
    >();

    return stream.pipe(
      Stream.filterEffect((item) =>
        Effect.map(Clock.currentTimeMillis, (now) =>
          Match.valueTags(item, {
            ThreadRemoved: ({ threadId }) => {
              lastSent.delete(threadId);

              return true;
            },
            ThreadUpdated: ({ thread }) => {
              const previous = lastSent.get(thread.id);

              if (
                previous !== undefined &&
                now - previous.sentAt < UNCHANGED_THREAD_SHELL_RESEND_MS &&
                sameThreadShell(thread, previous.thread)
              ) {
                return false;
              }

              lastSent.set(thread.id, { thread, sentAt: now });

              return true;
            },
            ProjectUpdated: () => true,
            ProjectRemoved: () => true,
          })
        )
      )
    );
  });

export class ShellLiveStreamLimits extends Context.Reference<LiveStreamLimits>(
  "cairn/server/shell/ShellLiveStreamLimits",
  { defaultValue: () => DEFAULT_LIVE_STREAM_LIMITS }
) {}

export type ShellStreamError = LiveStreamBufferError | ShellStoreError;

export class ShellStream extends Context.Service<
  ShellStream,
  {
    subscribe(
      input: SubscribeShellInput
    ): Stream.Stream<ShellStreamItem, ShellStreamError>;
  }
>()("cairn/server/shell/ShellStream") {
  static readonly layerNoDeps = Layer.effect(
    ShellStream,
    Effect.gen(function* () {
      const eventStore = yield* EventStore;
      const projects = yield* Projects;
      const threads = yield* ThreadRows;
      const snapshots = yield* ShellSnapshot;

      const projectItem = Effect.fnUntraced(function* (
        event: StoredShellEvent,
        projectId: ProjectId
      ) {
        const row = yield* projects.get(projectId);

        return Option.match(
          Option.filter(row, (project) => Option.isNone(project.deletedAt)),
          {
            onNone: (): ShellDelta =>
              ProjectRemovedItem.make({ sequence: event.sequence, projectId }),
            onSome: (project): ShellDelta =>
              ProjectUpdatedItem.make({
                sequence: event.sequence,
                project: project.shell,
              }),
          }
        );
      });

      const threadItem = Effect.fnUntraced(function* (
        event: StoredShellEvent,
        threadId: ThreadId
      ) {
        const row = yield* threads.get(threadId);

        return Option.match(Option.filter(row, isLiveThread), {
          onNone: (): ShellDelta =>
            ThreadRemovedItem.make({ sequence: event.sequence, threadId }),
          onSome: (thread): ShellDelta =>
            ThreadUpdatedItem.make({
              sequence: event.sequence,
              thread: thread.shell,
            }),
        });
      });

      const itemsFor = (events: ReadonlyArray<StoredShellEvent>) =>
        Effect.forEach(coalesceShellEvents(events), (event) =>
          event.aggregateKind === "project"
            ? projectItem(event, event.aggregateId)
            : threadItem(event, event.aggregateId)
        );

      const toShellStream = <E, R>(
        events: Stream.Stream<StoredShellEvent, E, R>
      ) =>
        events.pipe(
          Stream.groupedWithin(GROUP_SIZE, GROUP_WINDOW),
          Stream.mapEffect(itemsFor),
          Stream.flatMap(Stream.fromIterable),
          skipUnchangedThreadShells
        );

      const liveFrom = (afterSequence: number) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const limits = yield* ShellLiveStreamLimits;

            return bufferShellLiveStream(
              toShellStream(eventStore.eventsAfter(afterSequence, () => true)),
              limits
            );
          })
        );

      const replayable = Effect.fnUntraced(function* (
        afterSequence: number,
        highWater: number
      ) {
        const gap = highWater - afterSequence;

        if (gap < 0 || gap > SHELL_RESUME_MAX_GAP) {
          return false;
        }

        if (gap === 0) {
          return true;
        }

        const floor = yield* eventStore.earliestRetainedSequence;

        if (Option.isNone(floor) || floor.value > afterSequence + 1) {
          return false;
        }

        const stats = yield* eventStore.replayStats({
          afterSequence,
          throughSequence: highWater,
        });

        return stats.payloadBytes <= SHELL_REPLAY_PAYLOAD_BUDGET_BYTES;
      });

      const subscribe = (input: SubscribeShellInput) => {
        const marker: Stream.Stream<ShellStreamItem> =
          input.requestCompletionMarker
            ? Stream.make(ShellSynchronizedItem.make({}))
            : Stream.empty;

        const fromSnapshot = Effect.gen(function* () {
          const snapshot = yield* snapshots.load;

          return initialItems<ShellStreamItem>([
            ShellSnapshotItem.make({ snapshot }),
          ]).pipe(
            Stream.concat(marker),
            Stream.concat(liveFrom(snapshot.snapshotSequence))
          );
        });

        return Stream.unwrap(
          Effect.gen(function* () {
            if (Option.isNone(input.afterSequence)) {
              return yield* fromSnapshot;
            }

            const afterSequence = input.afterSequence.value;
            const highWater = yield* eventStore.latestSequence;

            if (!(yield* replayable(afterSequence, highWater))) {
              return yield* fromSnapshot;
            }

            const replay = toShellStream(
              eventStore.readRange({
                afterSequence,
                throughSequence: highWater,
              })
            );

            return replay.pipe(
              Stream.concat(marker),
              Stream.concat(liveFrom(highWater))
            );
          }).pipe(Effect.withSpan("ShellStream.subscribe"))
        );
      };

      return ShellStream.of({ subscribe });
    })
  );
}
