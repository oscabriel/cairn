import type { Context, RequestId } from "@earendil-works/pi-roam/v1";
import {
  BACKGROUND_CONTEXT,
  contribute,
  defineFacet,
  epochNow,
  isChordError,
  reportError,
  SessionRequests,
} from "@earendil-works/pi-roam/v1";
import type { RunEnd, RunEndApi } from "@earendil-works/pi-roam/v1/worker";
import {
  defineExtension,
  GenerationTask,
  hook,
  ToolTask,
  WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
  HarnessPlugins,
  SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";

import type { Notice } from "./contract.ts";
import { SessionNotices } from "./contract.ts";
import { pushPlugin } from "./plugin.ts";

const LOOK_MS = 1000;

const LOOK_FOR_MS = 60_000;

const OPEN_REQUESTS = 50;

const noticeOf = (end: RunEnd): Notice | undefined => {
  if (end.kind === "answered") {
    return { kind: "ended", how: "finished" };
  }

  return end.reason === "aborted"
    ? undefined
    : { kind: "ended", how: "failed" };
};

export default defineFacet((host) => {
  contribute(host, pushPlugin.id("notices"), (self) => {
    const { session } = self.registry(WorkerRuntime).value;
    const harness = self.registry(SessionHarness);
    const requests = self.get(SessionRequests, { session });
    const notices = self.get(SessionNotices, { session });
    const told = new Set<RequestId>();
    let lookUntil = epochNow() + LOOK_FOR_MS;
    let looking: Promise<number> | undefined;

    const tellOpen = async (): Promise<number> => {
      const { rows } = await requests.page(
        { closed: false, limit: OPEN_REQUESTS },
        BACKGROUND_CONTEXT
      );

      for (const { request, raisedAt } of rows) {
        if (!told.has(request)) {
          await notices.tell(
            { kind: "asks", request, raisedAt },
            BACKGROUND_CONTEXT
          );

          told.add(request);
        }
      }

      return rows.length;
    };

    const look = async (): Promise<number> => {
      looking ??= tellOpen();

      try {
        return await looking;
      } finally {
        looking = undefined;
      }
    };

    const lookInTime = async (): Promise<void> => {
      if (epochNow() > lookUntil) {
        return;
      }

      try {
        await look();
      } catch (error) {
        reportError("push: could not read the session's requests", error);
      }
    };

    self.open(
      async () => {
        const timer = setInterval(() => {
          void lookInTime();
        }, LOOK_MS);

        timer.unref();

        return timer;
      },
      async (timer) => {
        clearInterval(timer);
      }
    );

    const tellEnd = async (
      end: RunEnd,
      isMain: boolean,
      context: Context
    ): Promise<void> => {
      await looking;

      const waiting = await look();
      const notice = noticeOf(end);

      if (waiting === 0 && isMain && notice !== undefined) {
        await notices.tell(notice, context);
      }
    };

    const onRunEnd = async (
      end: RunEnd,
      api: RunEndApi,
      context: Context
    ): Promise<void> => {
      const open = harness.value;

      if (open === undefined || open.closing) {
        return;
      }

      const root = await open.durable.root(context);

      try {
        await tellEnd(end, root.id === api.conversationId, context);
      } catch (error) {
        if (!isChordError(error, "unavailable")) {
          throw error;
        }
      }
    };

    const keepLooking = async (): Promise<undefined> => {
      lookUntil = epochNow() + LOOK_FOR_MS;

      return undefined;
    };

    self.contribute(HarnessPlugins, [
      defineExtension({
        name: pushPlugin.id("notices"),
        hooks: [
          hook(ToolTask, { beforeTool: keepLooking }),
          hook(GenerationTask, { afterResponse: keepLooking, onRunEnd }),
        ],
      }),
    ]);
  });
});
