import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import type {
  EpochMs,
  SessionId,
  Static,
  ThingId,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  epochNow,
  until,
  withTicks,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import type { PagePerson } from "@earendil-works/pi-roam/v1/testing";
import { callAnswer, person, within } from "@earendil-works/pi-roam/v1/testing";

import {
  answersIn,
  context,
  TestPi,
  toolResultsIn,
} from "../../../tools/roam-kit.ts";
import type { Plan } from "../contract.ts";
import { ScheduleKind, SessionDelivery } from "../contract.ts";
import { schedulesPlugin } from "../plugin.ts";
import type { Begun } from "../store.ts";
import { ScheduleStore } from "../store.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let pi: TestPi;

beforeEach(async () => {
  pi = await TestPi.open([ROOT]);
});

afterEach(async () => {
  await pi.close();
});

const scheduleIn = async (
  workspace: WorkspaceId,
  plan: Static<typeof Plan>,
  maker: PagePerson = pi.owner
): Promise<ThingId> =>
  await pi.asServer(async (ctx) => {
    const made = await makeThing(
      await ctx.get(Things, {}),
      ScheduleKind,
      {
        workspace,
        name: "Morning check",
        input: plan,
        by: { kind: "person", person: maker.person },
      },
      ctx
    );

    return made.thing;
  });

const runNow = async (
  workspace: WorkspaceId,
  thing: ThingId
): Promise<void> => {
  await pi.asOwner(async (ctx) => {
    const edit = withTicks(
      await ctx.get(ScheduleKind.contract, { workspace, thing }),
      "edit"
    );

    assert.ok(edit);
    await edit.runNow({}, ctx);
  });
};

const standingWhen = async (
  workspace: WorkspaceId,
  thing: ThingId,
  how: string
) =>
  await pi.asOwner(async (ctx) => {
    const read = withTicks(
      await ctx.get(ScheduleKind.contract, { workspace, thing }),
      "read"
    );

    assert.ok(read);

    return await until(
      read.standing,
      (now) => now.last?.how === how,
      within(`a run ${how}`, ctx)
    );
  });

const sessionsIn = async (
  workspace: WorkspaceId
): Promise<ReadonlyArray<string>> =>
  await pi.asOwner(async (ctx) => {
    const { children } = await ctx.get(Workspace, { workspace });
    assert.ok(children !== undefined);

    const { rows } = await until(
      children,
      (now) => now.rows.some(({ name }) => name === "Morning check"),
      within("the new session", ctx)
    );

    return rows.map(({ name }) => name);
  });

it("messages its session once when the time comes", async () => {
  const session = await pi.session(await pi.scripted(["Checked.", "Twice."]));

  const schedule = await scheduleIn(session, {
    prompt: "Check the builds",
    timing: { kind: "once", at: (epochNow() + 1000) as EpochMs },
  });

  const standing = await standingWhen(session, schedule, "sent");
  assert.equal(standing.sent, 1);
  assert.equal(standing.due, null);

  const view = await pi.answered(session, "Checked.");
  assert.ok(JSON.stringify(view.entries).includes("Check the builds"));

  await pi.restart();
  assert.deepEqual(answersIn(await pi.answered(session, "Checked.")), [
    "Checked.",
  ]);
});

it("keeps its own times when run now", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));

  const schedule = await scheduleIn(session, {
    prompt: "Check the builds",
    timing: { kind: "every", minutes: 60 },
  });

  await runNow(session, schedule);
  const standing = await standingWhen(session, schedule, "sent");
  assert.ok(standing.due !== null && standing.due > epochNow() + 3_000_000);
  await pi.answered(session, "Checked.");
});

it("starts a new session each time in a project", async () => {
  await pi.scripted(["Checked."]);

  const schedule = await scheduleIn(pi.home, {
    prompt: "Check the builds",
    timing: { kind: "every", minutes: 60 },
  });

  await runNow(pi.home, schedule);
  await standingWhen(pi.home, schedule, "sent");

  assert.deepEqual(await sessionsIn(pi.home), ["Morning check"]);
});

it("refuses a time that has passed", async () => {
  await assert.rejects(
    scheduleIn(pi.home, {
      prompt: "Too late",
      timing: { kind: "once", at: (epochNow() - 1000) as EpochMs },
    }),
    /past/u
  );
});

it("lets an agent make a schedule and read it back", async () => {
  const code = `const { schedule } = await tools.cairn__schedules__schedule__make({
    name: "Nightly", plan: { prompt: "Tidy up", timing: { kind: "daily", time: "02:00", days: [0, 6], timeZone: "UTC" } } });
    return await tools.cairn__schedules__schedule__read({ schedule })`;

  const session = await pi.session(
    await pi.scripted([callAnswer("codemode", { code }), "Done."])
  );

  const results = toolResultsIn(await pi.ask(session, "go")).join("");
  assert.match(results, /Tidy up/u);
  assert.match(results, /"enabled":true/u);
});

const saved = async (
  who: PagePerson,
  workspace: WorkspaceId,
  thing: ThingId
): Promise<void> => {
  const client = await pi.server.client(who, context);

  await client.root(async (ctx) => {
    const edit = withTicks(
      await ctx.get(ScheduleKind.contract, { workspace, thing }),
      "edit"
    );

    assert.ok(edit);
    await edit.setPlan(
      { prompt: "Changed", timing: { kind: "every", minutes: 60 } },
      ctx
    );
  }, context);
};

it("runs as whoever saved it last, and not once they may no longer change it", async () => {
  await pi.scripted(["Checked."]);

  const eve = await person(
    pi.server,
    { name: "Eve", in: [pi.home], role: "editor" },
    context
  );

  const schedule = await scheduleIn(pi.home, {
    prompt: "Check the builds",
    timing: { kind: "every", minutes: 60 },
  });

  await saved(eve, pi.home, schedule);

  await pi.asOwner(async (ctx) => {
    const home = await ctx.get(Workspace, { workspace: pi.home });
    assert.ok(home.setRole);

    await home.setRole(
      { party: { kind: "person", person: eve.person }, role: "viewer" },
      ctx
    );
  });

  await runNow(pi.home, schedule);
  const { last } = await standingWhen(pi.home, schedule, "failed");
  assert.match(last?.why ?? "", /no longer change it/u);
});

it("stays where it is when saved from a place below", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));

  const schedule = await scheduleIn(pi.home, {
    prompt: "Check the builds",
    timing: { kind: "every", minutes: 60 },
  });

  await saved(pi.owner, session, schedule);

  await runNow(pi.home, schedule);
  await standingWhen(pi.home, schedule, "sent");
  assert.deepEqual((await sessionsIn(pi.home)).toSorted(), [
    "Errands",
    "Morning check",
  ]);
});

it("drops a claimed run once it is turned off, and says when one was missed", async () => {
  const schedule = "s1" as ThingId;
  const minute = 60_000;
  const start = (epochNow() + 1_000_000_000) as EpochMs;
  const later = (ms: number): EpochMs => (start + ms) as EpochMs;

  await pi.asServer(async (ctx) => {
    const store = await ctx.get(ScheduleStore, {});

    const make = async (): Promise<void> => {
      await store.make(
        {
          schedule,
          place: pi.home,
          maker: { kind: "server" },
          plan: { prompt: "x", timing: { kind: "once", at: later(minute) } },
          now: start,
        },
        ctx
      );
    };

    await make();
    assert.equal(
      (await store.take({ now: later(minute), underWay: [] }, ctx)).length,
      1
    );
    await store.setEnabled(
      { schedule, enabled: false, now: later(minute) },
      ctx
    );
    await store.setEnabled(
      { schedule, enabled: true, now: later(minute) },
      ctx
    );
    assert.deepEqual(
      await store.take({ now: later(minute + 1), underWay: [] }, ctx),
      []
    );

    await make();
    assert.equal(
      (await store.take({ now: later(minute), underWay: [] }, ctx)).length,
      1
    );
    assert.deepEqual(
      await store.take({ now: later(20 * minute), underWay: [] }, ctx),
      []
    );
    const page = await store.rows.one.page({ schedule }, 1, ctx);
    assert.equal(page.items[0]?.standing.last?.how, "missed");
  });
});

it("sends nothing to a session its maker may no longer write to", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));
  const eve = await person(
    pi.server,
    { name: "Eve", in: [session], role: "editor" },
    context
  );

  const schedule = await scheduleIn(
    session,
    { prompt: "Check the builds", timing: { kind: "every", minutes: 60 } },
    eve
  );

  await pi.asOwner(async (ctx) => {
    const here = await ctx.get(Workspace, { workspace: session });
    assert.ok(here.setRole);

    await here.setRole(
      { party: { kind: "person", person: eve.person }, role: "viewer" },
      ctx
    );
  });

  await runNow(session, schedule);
  const { last } = await standingWhen(session, schedule, "failed");
  assert.match(last?.why ?? "", /no longer/u);
});

it("does not finish a project's run in a session its maker may no longer write to", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));
  const eve = await person(
    pi.server,
    { name: "Eve", in: [pi.home], role: "editor" },
    context
  );

  const schedule = await scheduleIn(
    pi.home,
    { prompt: "Check the builds", timing: { kind: "every", minutes: 60 } },
    eve
  );

  await pi.asOwner(async (ctx) => {
    const here = await ctx.get(Workspace, { workspace: session });
    assert.ok(here.setRole);

    await here.setRole(
      { party: { kind: "person", person: eve.person }, role: "viewer" },
      ctx
    );
  });

  await pi.asServer(async (ctx) => {
    const store = await ctx.get(ScheduleStore, {});
    const now = epochNow();

    await Promise.all([
      store.runNow({ schedule, now }, ctx),
      store.started({ schedule, slot: now, session }, ctx),
    ]);
  });

  const { last } = await standingWhen(pi.home, schedule, "failed");
  assert.match(last?.why ?? "", /no longer write/u);
});

it("messages a session for its own agents", async () => {
  const code = `return await tools.cairn__schedules__schedule__make({
    name: "Nightly", plan: { prompt: "Tidy up", timing: { kind: "every", minutes: 60 } } })`;

  const session = await pi.session(
    await pi.scripted([callAnswer("codemode", { code }), "Made.", "Tidied."])
  );

  await pi.ask(session, "go", "Made.");
  await runNow(session, await pi.thingIn(session, ScheduleKind));
  await pi.answered(session, "Tidied.");
});

const MAIN = "1" as ConversationKey;

const HOURLY: Static<typeof Plan> = {
  prompt: "Check the builds",
  timing: { kind: "every", minutes: 60 },
};

const inMain = (session: SessionId): Begun => ({
  session,
  conversation: MAIN,
  prompt: HOURLY.prompt,
  maker: { kind: "person", person: pi.owner.person },
});

it("sends nothing once it is turned off", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));
  const slot = (epochNow() + 3_700_000) as EpochMs;
  const schedule = await scheduleIn(session, HOURLY);

  await pi.asServer(async (ctx) => {
    const store = await ctx.get(ScheduleStore, {});
    const [firing] = await store.take({ now: slot, underWay: [] }, ctx);
    assert.ok(firing !== undefined);

    const claimed = async (): Promise<boolean> =>
      await store.claim(
        { schedule, slot: firing.slot, begun: inMain(session) },
        ctx
      );

    assert.equal(await claimed(), true);
    await store.setEnabled({ schedule, enabled: false, now: slot }, ctx);
    assert.equal(await claimed(), false);
  });
});

const begun = async (
  { session, schedule }: { session: SessionId; schedule: ThingId },
  slot: EpochMs,
  isSent: boolean
): Promise<void> => {
  await pi.asServer(async (ctx) => {
    if (isSent) {
      const delivery = await ctx.get(SessionDelivery, { session });
      const { conversation } = await delivery.prepare({}, ctx);
      const requestId = `schedule:${schedule}:${slot}`;

      await delivery.send(
        { conversation, requestId, text: HOURLY.prompt, name: "Morning check" },
        ctx
      );
    }

    const store = await ctx.get(ScheduleStore, {});

    await Promise.all([
      store.runNow({ schedule, now: slot }, ctx),
      store.claim({ schedule, slot, begun: inMain(session) }, ctx),
    ]);
  });
};

const LATE_MS = 20 * 60_000;

it("keeps a run it began to its session when the schedule moved", async () => {
  const model = await pi.scripted(["Checked.", "Twice."]);
  const first = await pi.session(model);
  const second = await pi.session(model);
  const schedule = await scheduleIn(second, HOURLY);

  await begun({ session: first, schedule }, epochNow(), true);
  const { sent } = await standingWhen(second, schedule, "sent");
  assert.equal(sent, 1);
  assert.deepEqual(answersIn(await pi.answered(first, "Checked.")), [
    "Checked.",
  ]);
  assert.deepEqual(
    answersIn(await pi.viewWhen(second, "the session", () => true)),
    []
  );
});

it("tells a late run that was sent from one that was missed", async () => {
  const session = await pi.session(await pi.scripted(["Checked.", "Twice."]));
  const schedule = await scheduleIn(session, HOURLY);
  const slot = (epochNow() - LATE_MS) as EpochMs;

  await begun({ session, schedule }, slot, true);
  await standingWhen(session, schedule, "sent");

  await begun({ session, schedule }, (slot + 1) as EpochMs, false);
  const { last, sent } = await standingWhen(session, schedule, "missed");
  assert.equal(last?.at, slot + 1);
  assert.equal(sent, 1);
});

it("sends a run it began with the words it began with", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));

  const schedule = await scheduleIn(session, {
    ...HOURLY,
    prompt: "Water the plants",
  });

  await begun({ session, schedule }, epochNow(), false);
  const shown = JSON.stringify(await pi.answered(session, "Checked."));
  assert.ok(shown.includes(HOURLY.prompt));
  assert.ok(!shown.includes("Water the plants"));
});

const broke = (at: number) =>
  ({ at: at as EpochMs, how: "failed", why: "It broke." }) as const;

it("does not call a run failed while it may have been sent", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));
  const schedule = await scheduleIn(session, HOURLY);
  const now = epochNow();
  const slot = (now - 6 * LATE_MS) as EpochMs;

  const kept = await pi.asServer(async (ctx) => {
    const store = await ctx.get(ScheduleStore, {});

    const done = await Promise.all([
      store.runNow({ schedule, now: slot }, ctx),
      store.claim({ schedule, slot, begun: inMain(session) }, ctx),
      store.giveUp({ schedule, slot, tried: now, last: broke(now) }, ctx),
      store.take({ now: epochNow(), underWay: [] }, ctx),
      store.giveUp(
        { schedule, slot, tried: now, last: broke(now + 4 * LATE_MS) },
        ctx
      ),
    ]);

    return done[3].length;
  });

  assert.equal(kept, 1);
  const standing = await standingWhen(session, schedule, "failed");
  assert.equal(standing.last?.why, "It may have been sent. It broke.");
});

it("sends nothing for a schedule that no person or agent made", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));

  const schedule = await pi.asServer(async (ctx) => {
    const made = await makeThing(
      await ctx.get(Things, {}),
      ScheduleKind,
      {
        workspace: session,
        name: "Morning check",
        input: HOURLY,
        by: { kind: "plugin", plugin: schedulesPlugin.name },
      },
      ctx
    );

    return made.thing;
  });

  await runNow(session, schedule);
  const { sent } = await standingWhen(session, schedule, "failed");
  assert.equal(sent, 0);
});

it("does not call a run missed while it is under way", async () => {
  const session = await pi.session(await pi.scripted(["Checked."]));
  const schedule = await scheduleIn(session, HOURLY);
  const now = epochNow();
  const slot = (now - LATE_MS) as EpochMs;

  const done = await pi.asServer(async (ctx) => {
    const store = await ctx.get(ScheduleStore, {});

    return await Promise.all([
      store.runNow({ schedule, now: slot }, ctx),
      store.take({ now, underWay: [{ schedule, slot }] }, ctx),
      store.claim({ schedule, slot, begun: inMain(session) }, ctx),
    ]);
  });

  assert.deepEqual(done[1], []);
  assert.equal(done[2], true);
});
