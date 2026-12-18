import { Effect, Option } from "effect";

import type { Thread } from "../aggregates/Thread.ts";
import type { ThreadId } from "../Ids.ts";
import type { HarnessFailed, PiHarnessPort } from "../Ports.ts";
import type { Permissions } from "../Types.ts";

const samePermissions = (left: Permissions, right: Permissions): boolean =>
  left.mode === right.mode &&
  left.allow.length === right.allow.length &&
  left.allow.every((tool, index) => right.allow[index] === tool);

export const launchPermissions = (
  threads: Thread["Service"],
  harness: PiHarnessPort["Service"]
) => {
  const recorded = (threadId: ThreadId) =>
    threads
      .get(threadId)
      .pipe(
        Effect.map((state) =>
          state._tag === "Thread"
            ? Option.some(state.permissions)
            : Option.none()
        )
      );

  const current = (threadId: ThreadId, launched: Permissions) =>
    Effect.map(
      recorded(threadId),
      Option.getOrElse(() => launched)
    );

  const reconcile: (
    threadId: ThreadId,
    applied: Permissions
  ) => Effect.Effect<void, HarnessFailed> = Effect.fnUntraced(function* (
    threadId: ThreadId,
    applied: Permissions
  ) {
    const now = yield* recorded(threadId);

    if (Option.isSome(now) && !samePermissions(now.value, applied)) {
      yield* harness.setPermissions({ threadId, permissions: now.value });
      yield* reconcile(threadId, now.value);
    }
  });

  return { current, reconcile };
};
