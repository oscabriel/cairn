import { setTimeout as delay } from "node:timers/promises";

import type {
  Ctx,
  FacetHost,
  PiRoamPrincipal,
  Source,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  BACKGROUND_CONTEXT,
  callerKeyOf,
  contribute,
  epochNow,
  isChordError,
  reportError,
  sessionOf,
  until,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  makeWorkspace,
  ServerRuntime,
  SessionAccess,
  Things,
  WorkspaceKindOf,
} from "@earendil-works/pi-roam/v1/server";
import {
  SessionControl,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";

import type { LastRun } from "./contract.ts";
import { schedulesPlugin } from "./plugin.ts";
import type { Firing } from "./store.ts";
import { ScheduleStore } from "./store.ts";
import { MISSED_AFTER_MS } from "./timing.ts";

const LOOK_MS = 1000;

type Root = Ctx<PiRoamPrincipal>;

type Outcome = Pick<LastRun, "how" | "why">;

const sourceOf = (maker: Firing["maker"]): Source | undefined => {
  if (maker.kind === "person") {
    return { kind: "person", person: maker.person };
  }

  return maker.kind === "agent"
    ? { kind: "agent", session: maker.session }
    : undefined;
};

const newSession = async (
  { plan, place, schedule, slot, session }: Firing,
  { name, by }: { readonly name: string; readonly by: Source },
  root: Root
): Promise<WorkspaceId> => {
  if (session !== null) {
    return session;
  }

  const { workspace } = await makeWorkspace(
    await root.get(Things, {}),
    SessionWorkspace,
    { workspace: place, name: name || plan.prompt.slice(0, 80), input: {}, by },
    root
  );

  await (
    await root.get(ScheduleStore, {})
  ).started({ schedule, slot, session: workspace }, root);

  return workspace;
};

const mayMessage = async (
  maker: Firing["maker"],
  place: WorkspaceId,
  root: Root
): Promise<boolean> => {
  const access = await root.get(SessionAccess, {
    session: sessionOf(place),
    callerKey: callerKeyOf(maker),
  });

  const answer = await until(access.answer, () => true, root);

  return (
    answer?.ticks.includes(maker.kind === "person" ? "send" : "configure") ===
    true
  );
};

const sentTo = async (firing: Firing, root: Root): Promise<Outcome> => {
  const { schedule, place, maker, plan, slot, manual } = firing;
  const things = await root.get(Things, {});

  const callerKey = callerKeyOf(maker);

  const [answer, home, name, kind] = await Promise.all([
    things.answerOf({ workspace: place, thing: schedule, callerKey }, root),
    things.answerOf({ workspace: place, thing: place, callerKey }, root),
    things.nameOf({ thing: schedule }, root),
    root
      .get(WorkspaceKindOf, { workspace: place })
      .then(async (of) => await until(of.kind, () => true, root)),
  ]);

  const by = sourceOf(maker);

  if (
    answer?.depth !== 0 ||
    !answer.ticks.includes("edit") ||
    by === undefined
  ) {
    return {
      how: "failed",
      why: "It was moved, or whoever saved it last may no longer change it. Save it again where it is now.",
    };
  }

  const inSession = kind === SessionWorkspace.name;

  if (inSession && !(await mayMessage(maker, place, root))) {
    return {
      how: "failed",
      why: "Whoever saved it last may no longer write to this session.",
    };
  }

  if (!inSession && home?.makes?.includes(SessionWorkspace.name) !== true) {
    return {
      how: "failed",
      why: "Whoever saved it last may not start a session here.",
    };
  }

  const workspace = inSession
    ? place
    : await newSession(firing, { name: name ?? "", by }, root);

  const control = await root.get(SessionControl, {
    session: sessionOf(workspace),
  });

  if (inSession && !manual && plan.timing.kind === "every") {
    const { state } = await control.answer({}, root);

    if (state === "working") {
      return { how: "skipped", why: "The session was still working." };
    }
  }

  await control.send(
    {
      text: plan.prompt,
      author: {
        kind: "plugin",
        plugin: schedulesPlugin.name,
        name: name ?? "Schedule",
      },
      requestId: `schedule:${schedule}:${slot}`,
      whenBusy: "followUp",
    },
    root
  );

  return { how: "sent", why: "" };
};

const isRefusal = (error: unknown): boolean =>
  isChordError(error, "forbidden") ||
  isChordError(error, "invalid") ||
  isChordError(error, "gone");

const fire = async (firing: Firing, root: Root): Promise<void> => {
  const store = await root.get(ScheduleStore, {});

  const outcome = await sentTo(firing, root).catch(
    (error: unknown): Outcome => {
      const isLate = epochNow() - firing.slot > MISSED_AFTER_MS;

      if (!isRefusal(error) && !isLate) {
        throw error;
      }

      return {
        how: "failed",
        why: (error instanceof Error ? error.message : String(error)).slice(
          0,
          500
        ),
      };
    }
  );

  await store.record(
    {
      schedule: firing.schedule,
      slot: firing.slot,
      last: { at: epochNow(), ...outcome },
    },
    root
  );
};

const lookOnce = async (root: Root): Promise<void> => {
  const store = await root.get(ScheduleStore, {});
  const firings = await store.take({ now: epochNow() }, root);

  await Promise.all(
    firings.map(async (firing) => {
      await fire(firing, root).catch((error: unknown) => {
        reportError(
          `schedules: ${firing.schedule}: could not send`,
          error,
          root
        );
      });
    })
  );
};

export const serveRunner = (host: FacetHost<PiRoamPrincipal>): void => {
  contribute(host, schedulesPlugin.id("runner"), (self) => {
    const runtime = self.registry(ServerRuntime);

    self.open(
      async () => {
        const stopping = new AbortController();
        const context = withAbortSignal(stopping.signal, BACKGROUND_CONTEXT);

        const look = async (): Promise<void> => {
          while (!stopping.signal.aborted) {
            try {
              await runtime.value.host.root(lookOnce, context);
            } catch (error) {
              if (!stopping.signal.aborted) {
                reportError("schedules: could not look", error, context);
              }
            }

            await delay(LOOK_MS, undefined, { signal: stopping.signal }).catch(
              () => {}
            );
          }
        };

        return { stopping, done: look() };
      },
      async ({ stopping, done }) => {
        stopping.abort();
        await done;
      }
    );
  });
};
