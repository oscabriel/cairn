import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import {
  Capacity,
  CapacityFull,
  SlotAlreadyReserved,
  SlotReserved,
  slotFor,
} from "../aggregates/Capacity.ts";
import { Settings } from "../aggregates/Settings.ts";
import {
  CannotSpawnSubagent,
  handSpawnProblem,
  InvalidBudget,
  InvalidHandSpawn,
  InvalidModeCeiling,
  InvalidReadOnlySpawn,
  LaunchRequested,
  launchRequested,
  liveThread,
  ModelRequired,
  readOnlySpawnProblem,
  SubagentAlreadySpawned,
  subagentModes,
  Thread,
  ThreadArchivedError,
  ThreadExists,
  ThreadNotFound,
} from "../aggregates/Thread.ts";
import type { ThreadRecord, CannotSpawnReason } from "../aggregates/Thread.ts";
import { BRAIN_KEY, ThreadId } from "../Ids.ts";
import {
  BriefText,
  BudgetRequest,
  DoneWhenCommand,
  isValidBudget,
  ModelSpec,
  PermissionMode,
  Title,
  Workspace,
} from "../Types.ts";

export const MAX_SUBAGENT_DEPTH = 1;

export class SpawnSubagent extends Domain.Command(
  "SpawnSubagent",
  {
    input: {
      parentThreadId: ThreadId,
      childThreadId: ThreadId,
      title: Title,
      task: BriefText,
      model: Schema.OptionFromNullOr(ModelSpec),
      workspace: Workspace,
      mode: Schema.OptionFromNullOr(PermissionMode),
      budget: Schema.OptionFromNullOr(BudgetRequest),
      doneWhen: Schema.OptionFromNullOr(DoneWhenCommand),
    },
    events: [SlotReserved, LaunchRequested],
    rejects: [
      ThreadNotFound,
      ThreadArchivedError,
      ThreadExists,
      SubagentAlreadySpawned,
      CannotSpawnSubagent,
      InvalidModeCeiling,
      InvalidReadOnlySpawn,
      InvalidHandSpawn,
      InvalidBudget,
      ModelRequired,
      CapacityFull,
      SlotAlreadyReserved,
    ],
  },
  {
    description:
      "A working top-level thread starts a subagent on its own, with no Go: claim a live slot and launch the child under it with its brief, in one commit. The child runs on the named model, else its parent's, else the last used model, in a mode no wider than its parent's. A child started read only, or under a read-only parent, keeps read only as its ceiling, so nobody widens it later; it takes no worktree and no done-when command. A child placed in a folder on a hand runs on the model that hand's agent is set to, so it names none, is never read only and takes no done-when command. Refused while the parent is not working or is stopping, from a thread that is itself a child, and when no slot or model is free. The brain sends it on a thread's behalf; no device or peer may.",
  }
) {}

interface SpawnSubagentReads {
  readonly capacity: Domain.Decision.Read<typeof Capacity>;
  readonly parentThread: Domain.Decision.Read<typeof Thread>;
  readonly childThread: Domain.Decision.Read<typeof Thread>;
  readonly settings: Domain.Decision.Read<typeof Settings>;
}

const depthOf = (thread: ThreadRecord): number =>
  Option.isSome(thread.lineage) ? 1 : 0;

export const spawnRefusal = (
  parent: ThreadRecord
): Option.Option<CannotSpawnReason> => {
  if (depthOf(parent) >= MAX_SUBAGENT_DEPTH) {
    return Option.some("depth_exceeded");
  }

  if (parent.stopRequested) {
    return Option.some("stop_requested");
  }

  return parent.run.activity === "working"
    ? Option.none()
    : Option.some("not_working");
};

export class SpawnSubagentDecision extends Domain.Decision(SpawnSubagent, {
  reads: {
    capacity: Capacity,
    parentThread: Thread,
    childThread: Thread,
    settings: Settings,
  },
  keyOf: (command) => ({
    capacity: BRAIN_KEY,
    parentThread: command.parentThreadId,
    childThread: command.childThreadId,
    settings: BRAIN_KEY,
  }),
  decide: Effect.fn("SpawnSubagent.decide")(function* (
    { capacity, parentThread, childThread, settings }: SpawnSubagentReads,
    command: SpawnSubagent
  ) {
    const parent = liveThread(parentThread.state, command.parentThreadId);

    if (parent._tag !== "Thread") {
      return yield* parent;
    }

    const existing = childThread.state;

    if (existing._tag === "Thread") {
      return Option.exists(
        existing.lineage,
        (lineage) => lineage.parentThreadId === command.parentThreadId
      )
        ? yield* new SubagentAlreadySpawned({
            parentThreadId: command.parentThreadId,
            childThreadId: command.childThreadId,
          })
        : yield* new ThreadExists({ threadId: command.childThreadId });
    }

    const refusal = spawnRefusal(parent);

    if (Option.isSome(refusal)) {
      return yield* new CannotSpawnSubagent({
        parentThreadId: command.parentThreadId,
        reason: refusal.value,
      });
    }

    const onHand = command.workspace._tag === "HandFolder";
    const model = onHand
      ? Option.none()
      : Option.orElse(
          Option.orElse(command.model, () => parent.model),
          () => settings.state.lastUsedModel
        );

    if (Option.isNone(model) && !onHand) {
      return yield* new ModelRequired({ threadId: command.childThreadId });
    }

    const budget = Option.getOrElse(
      command.budget,
      (): BudgetRequest => settings.state.defaultBudget
    );

    if (!isValidBudget(budget)) {
      return yield* new InvalidBudget({ budget });
    }

    const modes = subagentModes(
      parent.permissions.mode,
      Option.getOrElse(command.mode, () => parent.permissions.mode)
    );
    const misplaced = onHand
      ? handSpawnProblem(modes.mode, command.doneWhen, command.model)
      : Option.none();

    if (Option.isSome(misplaced)) {
      return yield* misplaced.value;
    }

    const readOnly = readOnlySpawnProblem(
      modes.mode,
      command.workspace._tag,
      command.doneWhen
    );

    if (Option.isSome(readOnly)) {
      return yield* readOnly.value;
    }

    const requested = launchRequested({
      projectId: parent.projectId,
      lineage: Option.some({
        parentThreadId: command.parentThreadId,
        rootThreadId: command.parentThreadId,
        relation: "subagent" as const,
      }),
      title: Option.some(command.title),
      model,
      workspace: command.workspace,
      origin: Option.none(),
      modeCeiling: modes.modeCeiling,
      permissions: { mode: modes.mode, allow: [] },
      budget,
      initialPrompt: Option.some(command.task),
      doneWhen: command.doneWhen,
      forkFrom: Option.none(),
    });

    if (requested._tag !== "LaunchRequested") {
      return yield* requested;
    }

    const slot = slotFor(capacity.state, command.childThreadId);

    if (slot._tag !== "SlotReserved") {
      return yield* slot;
    }

    return [capacity.record(slot), childThread.record(requested)];
  }),
}) {}
