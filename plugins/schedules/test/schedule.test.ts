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
import { callAnswer, within } from "@earendil-works/pi-roam/v1/testing";

import { answersIn, TestPi, toolResultsIn } from "../../../tools/roam-kit.ts";
import type { Plan } from "../contract.ts";
import { ScheduleKind } from "../contract.ts";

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
  plan: Static<typeof Plan>
): Promise<ThingId> =>
  await pi.asServer(async (ctx) => {
    const made = await makeThing(
      await ctx.get(Things, {}),
      ScheduleKind,
      {
        workspace,
        name: "Morning check",
        input: plan,
        by: { kind: "person", person: pi.owner.person },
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

  const names = await pi.asOwner(async (ctx) => {
    const { children } = await ctx.get(Workspace, { workspace: pi.home });
    assert.ok(children !== undefined);

    const rows = await until(
      children,
      (now) => now.rows.length > 0,
      within("the new session", ctx)
    );

    return rows.rows.map(({ name }) => name);
  });

  assert.deepEqual(names, ["Morning check"]);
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
