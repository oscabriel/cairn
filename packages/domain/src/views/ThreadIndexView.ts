import * as Domain from "@alchemy.run/domain";

import { Thread, ThreadState } from "../aggregates/Thread.ts";

const evolveThread = Thread.definition.evolve;

export class ThreadIndexView extends Domain.View(
  "ThreadIndexView",
  {
    from: [Thread],
    key: Thread,
    state: ThreadState,
    initial: { _tag: "Absent" },
    evolve: {
      LaunchRequested: (thread, event, { envelope, source }) =>
        evolveThread.LaunchRequested(thread, event, {
          ...envelope,
          id: source.id,
        }),
      ThreadLaunched: (thread, event, { envelope, source }) =>
        evolveThread.ThreadLaunched(thread, event, {
          ...envelope,
          id: source.id,
        }),
      LaunchRetried: (thread, event, { envelope, source }) =>
        evolveThread.LaunchRetried(thread, event, {
          ...envelope,
          id: source.id,
        }),
      ThreadRenamed: (thread, event, { envelope, source }) =>
        evolveThread.ThreadRenamed(thread, event, {
          ...envelope,
          id: source.id,
        }),
      ModelChanged: (thread, event, { envelope, source }) =>
        evolveThread.ModelChanged(thread, event, {
          ...envelope,
          id: source.id,
        }),
      PermissionsChanged: (thread, event, { envelope, source }) =>
        evolveThread.PermissionsChanged(thread, event, {
          ...envelope,
          id: source.id,
        }),
      InteractionModeChanged: (thread, event, { envelope, source }) =>
        evolveThread.InteractionModeChanged(thread, event, {
          ...envelope,
          id: source.id,
        }),
      ToolSwitchesChanged: (thread, event, { envelope, source }) =>
        evolveThread.ToolSwitchesChanged(thread, event, {
          ...envelope,
          id: source.id,
        }),
      BudgetUpdated: (thread, event, { envelope, source }) =>
        evolveThread.BudgetUpdated(thread, event, {
          ...envelope,
          id: source.id,
        }),
      RunStarted: (thread, event, { envelope, source }) =>
        evolveThread.RunStarted(thread, event, {
          ...envelope,
          id: source.id,
        }),
      RunSettled: (thread, event, { envelope, source }) =>
        evolveThread.RunSettled(thread, event, {
          ...envelope,
          id: source.id,
        }),
      RunStopping: (thread, event, { envelope, source }) =>
        evolveThread.RunStopping(thread, event, {
          ...envelope,
          id: source.id,
        }),
      RunLinkLost: (thread, event, { envelope, source }) =>
        evolveThread.RunLinkLost(thread, event, {
          ...envelope,
          id: source.id,
        }),
      RunLinkFound: (thread, event, { envelope, source }) =>
        evolveThread.RunLinkFound(thread, event, {
          ...envelope,
          id: source.id,
        }),
      RunCorrected: (thread, event, { envelope, source }) =>
        evolveThread.RunCorrected(thread, event, {
          ...envelope,
          id: source.id,
        }),
      HandRunClosed: (thread, event, { envelope, source }) =>
        evolveThread.HandRunClosed(thread, event, {
          ...envelope,
          id: source.id,
        }),
      StopRequested: (thread, event, { envelope, source }) =>
        evolveThread.StopRequested(thread, event, {
          ...envelope,
          id: source.id,
        }),
      WakeHeld: (thread, event, { envelope, source }) =>
        evolveThread.WakeHeld(thread, event, { ...envelope, id: source.id }),
      ThreadArchived: (thread, event, { envelope, source }) =>
        evolveThread.ThreadArchived(thread, event, {
          ...envelope,
          id: source.id,
        }),
      ThreadUnarchived: (thread, event, { envelope, source }) =>
        evolveThread.ThreadUnarchived(thread, event, {
          ...envelope,
          id: source.id,
        }),
      ThreadDeleted: (thread, event, { envelope, source }) =>
        evolveThread.ThreadDeleted(thread, event, {
          ...envelope,
          id: source.id,
        }),
      LimitResumeArmed: (thread, event, { envelope, source }) =>
        evolveThread.LimitResumeArmed(thread, event, {
          ...envelope,
          id: source.id,
        }),
      LimitResumeDisarmed: (thread, event, { envelope, source }) =>
        evolveThread.LimitResumeDisarmed(thread, event, {
          ...envelope,
          id: source.id,
        }),
      LimitResumeDue: (thread, event, { envelope, source }) =>
        evolveThread.LimitResumeDue(thread, event, {
          ...envelope,
          id: source.id,
        }),
      AutoWakeCounted: (thread, event, { envelope, source }) =>
        evolveThread.AutoWakeCounted(thread, event, {
          ...envelope,
          id: source.id,
        }),
    },
  },
  {
    description:
      "One thread's control-plane record, folded from its events, for the views and policies that route by its project or lineage.",
  }
) {}
