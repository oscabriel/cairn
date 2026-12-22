import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import type {
  EpochMs,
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
import { ScheduleKind } from "../contract.ts";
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
    assert.equal((await store.take({ now: later(minute) }, ctx)).length, 1);
    await store.setEnabled(
      { schedule, enabled: false, now: later(minute) },
      ctx
    );
    await store.setEnabled(
      { schedule, enabled: true, now: later(minute) },
      ctx
    );
    assert.deepEqual(await store.take({ now: later(minute + 1) }, ctx), []);

    await make();
    assert.equal((await store.take({ now: later(minute) }, ctx)).length, 1);
    assert.deepEqual(await store.take({ now: later(20 * minute) }, ctx), []);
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
