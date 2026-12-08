import { Effect, Option } from "effect";

import { Thread } from "../aggregates/Thread.ts";
import { BRAIN_KEY } from "../Ids.ts";
import type { ThreadId } from "../Ids.ts";
import { PushPort } from "../Ports.ts";
import type { PushIntent, RequestId } from "../Ports.ts";
import { pushableDevices, SettingsView } from "../views/SettingsView.ts";
import { ShellSidebarView } from "../views/ShellSidebarView.ts";
import { ThreadIndexView } from "../views/ThreadIndexView.ts";

export const makePushSender = Effect.gen(function* () {
  const push = yield* PushPort;
  const settings = yield* SettingsView;
  const sidebar = yield* ShellSidebarView;
  const threads = yield* ThreadIndexView;

  return Effect.fn("PushTargets.send")(function* (
    threadId: ThreadId,
    intent: PushIntent,
    dedupeKey: RequestId
  ) {
    const devices = Option.match(
      yield* settings.get(BRAIN_KEY).pipe(Effect.orDie),
      { onNone: () => [], onSome: pushableDevices }
    );

    if (devices.length === 0) {
      return;
    }

    const thread = yield* threads.get(Thread.ref(threadId)).pipe(Effect.orDie);
    const groupThreadId = Option.match(thread, {
      onNone: () => threadId,
      onSome: (state) =>
        state._tag === "Thread"
          ? Option.match(state.lineage, {
              onNone: () => threadId,
              onSome: (lineage) => lineage.rootThreadId,
            })
          : threadId,
    });
    const badge = Option.match(
      yield* sidebar.get(BRAIN_KEY).pipe(Effect.orDie),
      { onNone: () => 0, onSome: (view) => view.needsYouCount }
    );

    yield* push.deliver({
      dedupeKey,
      deviceIds: devices,
      groupThreadId,
      badge,
      intent,
    });
  });
});
