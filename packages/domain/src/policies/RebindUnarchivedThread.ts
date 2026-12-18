import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import {
  isScratchProject,
  Project,
  projectTitleOf,
} from "../aggregates/Project.ts";
import { Thread, ThreadUnarchived } from "../aggregates/Thread.ts";
import { PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { threadRoleOf } from "../Types.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class RebindUnarchivedThread extends Domain.Policy(
  "RebindUnarchivedThread",
  { from: Thread, on: [ThreadUnarchived] },
  {
    description:
      "Give an unarchived thread's conversation its role again, with the tools that role is offered, as the boot pass gives every open thread: the boot pass skips an archived thread, so one archived across a restart, or with no role recorded, gets it here before its next run. One that was in plan mode gets read only with it. A thread never launched, and one a peer brain runs, are left alone.",
  }
) {}

export const RebindUnarchivedThreadLive = RebindUnarchivedThread.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const threads = yield* Thread;
    const projects = yield* Project;

    return Effect.fn("RebindUnarchivedThread.handle")(function* ({ source }) {
      const thread = yield* threads.get(source).pipe(Effect.orDie);

      if (
        thread._tag !== "Thread" ||
        thread.deleted ||
        thread.archived ||
        !thread.launched
      ) {
        return;
      }

      const placement = yield* peers.placementOf(source.id).pipe(Effect.orDie);

      if (Option.isSome(placement)) {
        yield* Effect.logDebug("a peer brain runs this thread").pipe(
          Effect.annotateLogs({ threadId: source.id })
        );
        return;
      }

      const project = yield* projects
        .get(Project.ref(thread.projectId))
        .pipe(Effect.orDie);

      yield* harness
        .rebindRole({
          threadId: source.id,
          role: threadRoleOf(thread.lineage, isScratchProject(project)),
          origin: thread.origin,
          projectTitle: projectTitleOf(project),
          heldByPlanMode: Option.isSome(thread.heldByPlanMode),
        })
        .pipe(Effect.orDie);
    });
  }),
  { retry: policyRetry }
);
