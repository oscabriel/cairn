import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import {
  AlreadySettled,
  Approval,
  ApprovalAnswered,
  answeredBy,
  ApprovalNotFound,
  InvalidDecision,
  pendingApproval,
} from "../aggregates/Approval.ts";
import {
  Capacity,
  CapacityFull,
  SlotAlreadyReserved,
  SlotReserved,
  slotFor,
} from "../aggregates/Capacity.ts";
import { Settings } from "../aggregates/Settings.ts";
import {
  InvalidModeCeiling,
  InvalidReadOnlySpawn,
  LaunchRequested,
  launchRequested,
  liveThread,
  ModelRequired,
  readOnlySpawnProblem,
  subagentModes,
  Thread,
  ThreadArchivedError,
  ThreadExists,
  ThreadNotFound,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { ApprovalId, BRAIN_KEY, ThreadId } from "../Ids.ts";
import { briefTextOf, Budget, clampMode, Decider, Note } from "../Types.ts";

export class ApproveAndReserveSubagent extends Domain.Command(
  "ApproveAndReserveSubagent",
  {
    middleware: [AuthMiddleware],
    input: {
      approvalId: ApprovalId,
      parentThreadId: ThreadId,
      childThreadId: ThreadId,
      note: Note,
      budget: Schema.OptionFromNullOr(Budget),
      decider: Schema.OptionFromOptionalKey(Decider),
    },
    events: [ApprovalAnswered, SlotReserved, LaunchRequested],
    rejects: [
      ApprovalNotFound,
      AlreadySettled,
      InvalidDecision,
      ThreadNotFound,
      ThreadArchivedError,
      ThreadExists,
      CapacityFull,
      SlotAlreadyReserved,
      InvalidModeCeiling,
      InvalidReadOnlySpawn,
      ModelRequired,
      Forbidden,
    ],
  },
  {
    description:
      "Go on a subagent's brief: accept it, claim a live slot and launch the child under its parent with the brief's task as its first input, in one commit. The child runs on the brief's model, else its parent's, else the last used model, and is refused when there is none. A brief in read only, or under a read-only parent, starts a child whose ceiling is read only, and is refused with a worktree. The decider is the actor who answers.",
  }
) {}

interface ApproveAndReserveSubagentReads {
  readonly approval: Domain.Decision.Read<typeof Approval>;
  readonly capacity: Domain.Decision.Read<typeof Capacity>;
  readonly parentThread: Domain.Decision.Read<typeof Thread>;
  readonly childThread: Domain.Decision.Read<typeof Thread>;
  readonly settings: Domain.Decision.Read<typeof Settings>;
}

export class ApproveAndReserveSubagentDecision extends Domain.Decision(
  ApproveAndReserveSubagent,
  {
    reads: {
      approval: Approval,
      capacity: Capacity,
      parentThread: Thread,
      childThread: Thread,
      settings: Settings,
    },
    keyOf: (command) => ({
      approval: command.approvalId,
      capacity: BRAIN_KEY,
      parentThread: command.parentThreadId,
      childThread: command.childThreadId,
      settings: BRAIN_KEY,
    }),
    decide: Effect.fn("ApproveAndReserveSubagent.decide")(function* (
      {
        approval,
        capacity,
        parentThread,
        childThread,
        settings,
      }: ApproveAndReserveSubagentReads,
      command: ApproveAndReserveSubagent
    ) {
      const pending = pendingApproval(approval.state, command.approvalId);

      if (pending._tag !== "Requested") {
        return yield* pending;
      }

      const brief = pending.payload;

      if (brief._tag !== "subagent_brief") {
        return yield* new InvalidDecision({
          approvalId: command.approvalId,
          reason: "kind_mismatch",
        });
      }

      if (pending.threadId !== command.parentThreadId) {
        return yield* new InvalidDecision({
          approvalId: command.approvalId,
          reason: "thread_mismatch",
        });
      }

      const answered = yield* answeredBy(
        command.approvalId,
        pending,
        {
          _tag: "subagent_brief",
          decision: "go",
          note: command.note,
          budget: command.budget,
        },
        command.decider
      );

      const parent = liveThread(parentThread.state, command.parentThreadId);

      if (parent._tag !== "Thread") {
        return yield* parent;
      }

      if (childThread.state._tag === "Thread") {
        return yield* new ThreadExists({ threadId: command.childThreadId });
      }

      const model = Option.orElse(
        Option.orElse(brief.model, () => parent.model),
        () => settings.state.lastUsedModel
      );

      if (Option.isNone(model)) {
        return yield* new ModelRequired({ threadId: command.childThreadId });
      }

      const slot = slotFor(capacity.state, command.childThreadId);

      if (slot._tag !== "SlotReserved") {
        return yield* slot;
      }

      const modes = subagentModes(
        parent.permissions.mode,
        clampMode(brief.mode, parent.permissions.mode)
      );
      const readOnly = readOnlySpawnProblem(
        modes.mode,
        brief.workspace._tag,
        Option.none()
      );

      if (Option.isSome(readOnly)) {
        return yield* readOnly.value;
      }

      const requested = launchRequested({
        projectId: parent.projectId,
        lineage: Option.some({
          parentThreadId: command.parentThreadId,
          rootThreadId: Option.match(parent.lineage, {
            onNone: () => command.parentThreadId,
            onSome: (lineage) => lineage.rootThreadId,
          }),
          relation: "subagent" as const,
        }),
        title: Option.some(brief.title),
        model,
        workspace: brief.workspace,
        origin: Option.none(),
        modeCeiling: modes.modeCeiling,
        permissions: { mode: modes.mode, allow: [] },
        budget: Option.getOrElse(command.budget, () => brief.budget),
        initialPrompt: briefTextOf(brief.task),
        doneWhen: Option.none(),
        forkFrom: Option.none(),
      });

      if (requested._tag !== "LaunchRequested") {
        return yield* requested;
      }

      return [
        approval.record(answered),
        capacity.record(slot),
        childThread.record(requested),
      ];
    }),
  }
) {}
