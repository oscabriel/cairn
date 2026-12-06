import { SubmissionId } from "@cairn/protocol/Ids";
import type { EntryId, ThreadId } from "@cairn/protocol/Ids";
import { Effect, Option, Predicate, Stream } from "effect";

import type { HarnessEvent, HarnessSeam } from "../HarnessSeam.ts";
import type { SubagentFaultSet } from "../SubagentFaults.ts";
import type { TranscriptLine } from "./Transcript.ts";

export type SeamMutation =
  | "drop_run_terminal"
  | "reorder_events"
  | "lose_queued_input"
  | "skip_snapshot";

export type SubagentMutation =
  | "drop_note"
  | "deliver_twice"
  | "wake_stopped_parent"
  | "route_approval_to_parent";

export type ReadMutation =
  | "drop_history_entry"
  | "hide_pending_record"
  | "read_neighbour_entry";

export type Mutation = SeamMutation | SubagentMutation | ReadMutation;

export const MUTATIONS: ReadonlyArray<SeamMutation> = [
  "drop_run_terminal",
  "reorder_events",
  "lose_queued_input",
  "skip_snapshot",
];

export const SUBAGENT_MUTATIONS: ReadonlyArray<SubagentMutation> = [
  "drop_note",
  "deliver_twice",
  "wake_stopped_parent",
  "route_approval_to_parent",
];

export const READ_MUTATIONS: ReadonlyArray<ReadMutation> = [
  "drop_history_entry",
  "hide_pending_record",
  "read_neighbour_entry",
];

export const READ_LINES: Readonly<
  Record<ReadMutation, ReadonlyArray<TranscriptLine["type"]>>
> = {
  drop_history_entry: ["expect_history"],
  hide_pending_record: ["expect_inspect"],
  read_neighbour_entry: ["expect_entry", "expect_entry_image"],
};

export const faultsOf = (
  mutations: ReadonlySet<Mutation>
): SubagentFaultSet => ({
  dropNote: mutations.has("drop_note"),
  deliverTwice: mutations.has("deliver_twice"),
  freshIds: false,
  seamOwnIds: false,
  wakeStoppedParent: mutations.has("wake_stopped_parent"),
  routeApprovalToParent: mutations.has("route_approval_to_parent"),
  freshQuestionIds: false,
});

const isRunTerminal = Predicate.isTagged("RunTerminal");

const swapPairs = (events: Stream.Stream<HarnessEvent>) =>
  events.pipe(
    Stream.mapAccum(
      () => Option.none<HarnessEvent>(),
      (held, event) =>
        Option.match(held, {
          onNone: () => [Option.some(event), []] as const,
          onSome: (first) =>
            [Option.none<HarnessEvent>(), [event, first]] as const,
        })
    )
  );

export interface MutationState {
  readonly inputs: Map<ThreadId, number>;
}

export const breakSeam = (
  seam: HarnessSeam["Service"],
  mutations: ReadonlySet<Mutation>,
  state: MutationState
): HarnessSeam["Service"] => {
  const { inputs } = state;

  let { events } = seam;

  if (mutations.has("drop_run_terminal")) {
    events = events.pipe(Stream.filter((event) => !isRunTerminal(event)));
  }

  if (mutations.has("reorder_events")) {
    events = swapPairs(events);
  }

  const submit: HarnessSeam["Service"]["submit"] = (threadId, input) => {
    const count = (inputs.get(threadId) ?? 0) + 1;

    inputs.set(threadId, count);

    if (mutations.has("lose_queued_input") && count % 2 === 0) {
      return Effect.succeed({
        submissionId: SubmissionId.make(1),
        status: "queued" as const,
      });
    }

    return seam.submit(threadId, input);
  };

  const watch: HarnessSeam["Service"]["watch"] = (threadId) =>
    mutations.has("skip_snapshot")
      ? seam.watch(threadId).pipe(Stream.drop(1))
      : seam.watch(threadId);

  const history: HarnessSeam["Service"]["history"] = (threadId, query) =>
    mutations.has("drop_history_entry")
      ? Effect.map(seam.history(threadId, query), (page) => ({
          ...page,
          entries: page.entries.slice(0, -1),
        }))
      : seam.history(threadId, query);

  const inspect: HarnessSeam["Service"]["inspect"] = mutations.has(
    "hide_pending_record"
  )
    ? Effect.map(seam.inspect, (live) =>
        live.map((thread) => ({
          ...thread,
          pendingApprovals: thread.pendingApprovals
            .toSorted((a, b) => a.askedAt - b.askedAt)
            .slice(1),
        }))
      )
    : seam.inspect;

  const neighbour = (threadId: ThreadId, entryId: EntryId) =>
    Effect.map(seam.history(threadId, { before: entryId, limit: 1 }), (page) =>
      Option.getOrElse(
        Option.map(
          Option.fromUndefinedOr(page.entries[0]),
          (entry) => entry.id
        ),
        () => entryId
      )
    );

  const entry: HarnessSeam["Service"]["entry"] = (threadId, entryId) =>
    mutations.has("read_neighbour_entry")
      ? Effect.flatMap(neighbour(threadId, entryId), (read) =>
          seam.entry(threadId, read)
        )
      : seam.entry(threadId, entryId);

  const entryImage: HarnessSeam["Service"]["entryImage"] = (
    threadId,
    entryId,
    index
  ) =>
    mutations.has("read_neighbour_entry")
      ? Effect.flatMap(neighbour(threadId, entryId), (read) =>
          seam.entryImage(threadId, read, index)
        )
      : seam.entryImage(threadId, entryId, index);

  return {
    ...seam,
    events,
    submit,
    watch,
    history,
    entry,
    entryImage,
    inspect,
  };
};
