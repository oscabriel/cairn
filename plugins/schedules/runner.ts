import { setTimeout as delay } from "node:timers/promises";

import type {
  Context,
  Ctx,
  EpochMs,
  FacetHost,
  PiRoamPrincipal,
  SessionId,
  Source,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  BACKGROUND_CONTEXT,
  callerKeyOf,
  contribute,
  epochNow,
  forbidden,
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
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";

import type { LastRun } from "./contract.ts";
import { SessionDelivery } from "./contract.ts";
import { schedulesPlugin } from "./plugin.ts";
import type { Begun, Firing } from "./store.ts";
import { ScheduleStore } from "./store.ts";
import { MISSED_AFTER_MS } from "./timing.ts";

const LOOK_MS = 1000;

const SEND_MS = 2000;

const FIRE_MS = 30_000;

const NOT_LET_IN = "Whoever saved it last may no longer write to this session.";

const MOVED =
  "It was moved, or whoever saved it last may no longer change it. Save it again where it is now.";

type Root = Ctx<PiRoamPrincipal>;

type Open = <T>(
  run: (root: Root) => Promise<T>,
  context: Context
) => Promise<T>;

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
  { plan, place, schedule, slot, maker }: Firing,
  name: string,
  root: Root
): Promise<WorkspaceId> => {
  const by = sourceOf(maker);

  if (by === undefined) {
    throw forbidden(MOVED);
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
  session: SessionId,
  root: Root
): Promise<boolean> => {
  const access = await root.get(SessionAccess, {
    session,
    callerKey: callerKeyOf(maker),
  });

  const answer = await until(access.answer, () => true, root);

  return (
    answer?.ticks.includes(maker.kind === "person" ? "send" : "configure") ===
    true
  );
};

const refusalOf = async (
  { schedule, place, maker }: Firing,
  into: { readonly isSession: boolean; readonly session: SessionId | null },
  root: Root
): Promise<string | undefined> => {
  const things = await root.get(Things, {});
  const callerKey = callerKeyOf(maker);

  const [answer, home, mayWrite] = await Promise.all([
    things.answerOf({ workspace: place, thing: schedule, callerKey }, root),
    things.answerOf({ workspace: place, thing: place, callerKey }, root),
    into.session === null ? true : mayMessage(maker, into.session, root),
  ]);

  if (answer?.depth !== 0 || !answer.ticks.includes("edit")) {
    return MOVED;
  }

  if (
    !into.isSession &&
    home?.makes?.includes(SessionWorkspace.name) !== true
  ) {
    return "Whoever saved it last may not start a session here.";
  }

  return mayWrite ? undefined : NOT_LET_IN;
};

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const requestIdOf = ({ schedule, slot }: Firing): string =>
  `schedule:${schedule}:${slot}`;

const SENT: Outcome = { how: "sent", why: "" };

const wasSent = async (firing: Firing, root: Root): Promise<boolean> => {
  if (firing.begun === null) {
    return false;
  }

  const { session, conversation } = firing.begun;

  const delivery = await root.get(SessionDelivery, {
    session: sessionOf(session),
  });

  try {
    return await delivery.wasSent(
      { conversation, requestId: requestIdOf(firing) },
      root
    );
  } catch (error) {
    throw new Error(`Could not ask whether it was sent: ${reasonOf(error)}`, {
      cause: error,
    });
  }
};

type Make = (firing: Firing, name: string) => Promise<WorkspaceId>;

const sessionFor = async (
  firing: Firing,
  into: { readonly isSession: boolean; readonly name: string },
  make: Make
): Promise<WorkspaceId> => {
  const known =
    firing.begun?.session ??
    firing.session ??
    (into.isSession ? firing.place : null);

  return known ?? (await make(firing, into.name));
};

const deliver = async (
  firing: Firing,
  into: Begun & { readonly name: string },
  root: Root
): Promise<Outcome | undefined> => {
  const { name, ...begun } = into;
  const { schedule, slot } = firing;
  const store = await root.get(ScheduleStore, {});

  if (!(await store.claim({ schedule, slot, begun }, root))) {
    return undefined;
  }

  const delivery = await root.get(SessionDelivery, {
    session: sessionOf(begun.session),
  });

  await delivery.send(
    {
      conversation: begun.conversation,
      text: begun.prompt,
      name: name === "" ? "Schedule" : name,
      requestId: requestIdOf(firing),
    },
    withAbortSignal(AbortSignal.timeout(SEND_MS), root)
  );

  return SENT;
};

const sendTo = async (
  taken: Firing,
  { root, make }: { readonly root: Root; readonly make: Make }
): Promise<Outcome | undefined> => {
  if (await wasSent(taken, root)) {
    return SENT;
  }

  if (taken.isLate) {
    return { how: "missed", why: "" };
  }

  const firing = { ...taken, maker: taken.begun?.maker ?? taken.maker };
  const { schedule, place, maker, plan, manual } = firing;
  const things = await root.get(Things, {});

  const [named, kind] = await Promise.all([
    things.nameOf({ thing: schedule }, root),
    root
      .get(WorkspaceKindOf, { workspace: place })
      .then(async (of) => await until(of.kind, () => true, root)),
  ]);

  if (sourceOf(maker) === undefined) {
    return { how: "failed", why: MOVED };
  }

  const name = named ?? "";
  const isSession = kind === SessionWorkspace.name;

  const early = await refusalOf(
    firing,
    { isSession, session: isSession ? sessionOf(place) : null },
    root
  );

  if (early !== undefined) {
    return { how: "failed", why: early };
  }

  const session = sessionOf(
    await sessionFor(firing, { isSession, name }, make)
  );

  const delivery = await root.get(SessionDelivery, { session });
  const now = await delivery.prepare({}, root);

  if (isSession && !manual && plan.timing.kind === "every" && now.working) {
    return { how: "skipped", why: "The session was still working." };
  }

  const late = await refusalOf(firing, { isSession, session }, root);

  if (late !== undefined) {
    return { how: "failed", why: late };
  }

  const begun = firing.begun ?? {
    session,
    conversation: now.conversation,
    prompt: plan.prompt,
    maker,
  };

  return await deliver(firing, { ...begun, name }, root);
};

const isRefusal = (error: unknown): boolean =>
  isChordError(error, "forbidden") ||
  isChordError(error, "invalid") ||
  isChordError(error, "gone");

const failure = (error: unknown): LastRun => ({
  at: epochNow(),
  how: "failed",
  why: reasonOf(error).slice(0, 500),
});

interface Look {
  readonly root: Root;
  readonly open: Open;
}

const fire = async (
  firing: Firing,
  { root, open, tried }: Look & { readonly tried: EpochMs }
): Promise<void> => {
  const { schedule, slot } = firing;
  const store = await root.get(ScheduleStore, {});

  let making: Promise<unknown> = Promise.resolve();

  const make: Make = async (each, name) => {
    const made = newSession(each, name, root);
    making = made;

    return await made;
  };

  const outcome = await open(
    async (bounded) => await sendTo(firing, { root: bounded, make }),
    withAbortSignal(AbortSignal.timeout(FIRE_MS), root)
  ).catch(async (error: unknown): Promise<Outcome> => {
    await Promise.allSettled([making]);

    if (isRefusal(error)) {
      return failure(error);
    }

    if (epochNow() - tried > MISSED_AFTER_MS) {
      await store.giveUp({ schedule, slot, tried, last: failure(error) }, root);
    }

    throw error;
  });

  if (outcome === undefined) {
    return;
  }

  await store.record(
    {
      schedule,
      slot,
      last: { ...outcome, at: outcome.how === "missed" ? slot : epochNow() },
    },
    root
  );
};

interface UnderWay {
  readonly schedule: Firing["schedule"];
  readonly slot: EpochMs;
  readonly done: Promise<void>;
}

class Runs {
  readonly #open: Open;
  readonly #stopping: AbortSignal;
  readonly #context: Context;
  readonly #tries = new Map<string, EpochMs>();
  readonly #underWay = new Map<string, UnderWay>();

  constructor(open: Open, stopping: AbortSignal) {
    this.#open = open;
    this.#stopping = stopping;
    this.#context = withAbortSignal(stopping, BACKGROUND_CONTEXT);
  }

  async look(): Promise<void> {
    const busy = new Set(this.#underWay.keys());

    const underWay = [...this.#underWay.values()].map(({ schedule, slot }) => ({
      schedule,
      slot,
    }));

    const firings = await this.#open(async (root) => {
      const store = await root.get(ScheduleStore, {});

      return await store.take({ now: epochNow(), underWay }, root);
    }, this.#context);

    const current = new Set(firings.map(requestIdOf));

    for (const id of this.#tries.keys()) {
      if (!current.has(id) && !busy.has(id)) {
        this.#tries.delete(id);
      }
    }

    for (const firing of firings) {
      const { schedule, slot } = firing;

      this.#underWay.set(requestIdOf(firing), {
        schedule,
        slot,
        done: this.#run(firing),
      });
    }
  }

  async ended(): Promise<void> {
    const underWay = [...this.#underWay.values()];

    await Promise.all(
      underWay.map(async ({ done }) => {
        await done;
      })
    );
  }

  async #run(firing: Firing): Promise<void> {
    const id = requestIdOf(firing);
    const before = this.#tries.get(id);
    const tried = before ?? epochNow();
    this.#tries.set(id, tried);

    try {
      await this.#open(async (root) => {
        await fire(firing, { root, open: this.#open, tried });
      }, this.#context);
    } catch (error) {
      if (before === undefined && !this.#stopping.aborted) {
        reportError(
          `schedules: ${firing.schedule}: could not send yet`,
          error,
          this.#context
        );
      }
    } finally {
      this.#underWay.delete(id);
    }
  }
}

export const serveRunner = (host: FacetHost<PiRoamPrincipal>): void => {
  contribute(host, schedulesPlugin.id("runner"), (self) => {
    const runtime = self.registry(ServerRuntime);

    self.open(
      async () => {
        const stopping = new AbortController();

        const runs = new Runs(
          async (run, within) => await runtime.value.host.root(run, within),
          stopping.signal
        );

        const look = async (): Promise<void> => {
          while (!stopping.signal.aborted) {
            try {
              await runs.look();
            } catch (error) {
              if (!stopping.signal.aborted) {
                reportError(
                  "schedules: could not look",
                  error,
                  BACKGROUND_CONTEXT
                );
              }
            }

            await delay(LOOK_MS, undefined, { signal: stopping.signal }).catch(
              () => {}
            );
          }

          await runs.ended();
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
