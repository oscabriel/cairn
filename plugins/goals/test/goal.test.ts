import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
  Request,
  until,
  withTicks,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { callAnswer, ids, within } from "@earendil-works/pi-roam/v1/testing";

import { TestPi, toolResultsIn } from "../../../tools/roam-kit.ts";
import { commandText } from "../command-text.ts";
import type { Goal, Judge } from "../contract.ts";
import { GoalAccept, GoalsKind, SessionGoal } from "../contract.ts";
import { reachesPastJudging } from "../judging.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let pi: TestPi;

beforeEach(async () => {
  pi = await TestPi.open([ROOT]);
});

afterEach(async () => {
  await pi.close();
});

const tool = (name: string, args: unknown): string =>
  callAnswer("codemode", {
    code: `return await tools.cairn__goals__tools__${name}(${JSON.stringify(args)})`,
  });

const proposing = (...judges: ReadonlyArray<Judge>): string =>
  tool("propose", {
    objective: "Ship the thing",
    criteria: judges.map((judge, index) => ({
      id: `c${index + 1}`,
      text: `Criterion ${index + 1}`,
      judge,
    })),
  });

const respond = async (accept: boolean): Promise<void> => {
  const request = await pi.asked(GoalAccept.name);

  await pi.asOwner(async (ctx) => {
    const asked = await ctx.get(Request, { request });
    assert.ok(asked.answer && asked.decline);

    await (accept
      ? asked.answer({ answer: { accept: "yes" } }, ctx)
      : asked.decline({}, ctx));
  });
};

const goalWhen = async (
  session: SessionId,
  what: string,
  ready: (goal: Goal | null) => boolean
): Promise<Goal | null> =>
  await pi.asOwner(async (ctx) => {
    const { goal } = await ctx.get(SessionGoal, { session });

    return await until(
      goal,
      (now) => now !== undefined && ready(now),
      within(what, ctx)
    );
  });

const chooseJudge = async (
  session: SessionId,
  judge: ModelChoice
): Promise<void> => {
  await pi.asServer(async (ctx) => {
    await makeThing(
      await ctx.get(Things, {}),
      GoalsKind,
      {
        workspace: session,
        name: "Goals",
        input: { judge },
        by: { kind: "person", person: pi.owner.person },
      },
      ctx
    );
  });
};

it("binds an accepted goal and lets a command decide", async () => {
  const session = await pi.session(
    await pi.scripted([
      proposing(
        { kind: "command", argv: ["test", "-e", "done.txt"], seconds: 10 },
        { kind: "user" }
      ),
      tool("check", {}),
      callAnswer("bash", { command: "touch done.txt" }),
      tool("check", { criteria: ["c1"] }),
      "Done.",
    ])
  );

  await pi.send(session, "go");
  await respond(true);
  const view = await pi.answered(session);
  const results = toolResultsIn(view).join("\n");
  assert.match(results, /"how":"unmet"/u);
  assert.match(results, /left to the person/u);

  const goal = await goalWhen(
    session,
    "the verdict",
    (now) => now?.criteria[0]?.verdict?.met === true
  );

  assert.equal(goal?.criteria[1]?.verdict, null);
});

it("leaves the session without a goal when declined", async () => {
  const session = await pi.session(
    await pi.scripted([proposing({ kind: "user" }), "Done."])
  );

  await pi.send(session, "go");
  await respond(false);
  const view = await pi.answered(session);
  assert.match(toolResultsIn(view).join("\n"), /did not accept/u);
  assert.equal(await goalWhen(session, "the goal", () => true), null);
});

it("stops waiting for a question that archiving its session closed", async () => {
  const session = await pi.session(
    await pi.scripted([proposing({ kind: "user" }), "Done."])
  );

  await pi.send(session, "go");
  await pi.asked(GoalAccept.name);
  await pi.archived(session, true);
  await pi.archived(session, false);

  const results = toolResultsIn(await pi.answered(session)).join("\n");
  assert.match(results, /its answer never arrived/u);
  assert.equal(await goalWhen(session, "no goal", () => true), null);
});

it("has a model other than the session's decide", async () => {
  const judge = {
    ...(await pi.scripted([
      callAnswer("reply", { met: true, evidence: "a.txt says so" }),
    ])),
    model: ids.model("faux-thinking"),
  };

  const session = await pi.session(
    await pi.scripted([
      proposing({ kind: "model", rubric: "a.txt says so" }),
      tool("check", {}),
      "Done.",
    ])
  );

  await chooseJudge(session, judge);
  await pi.send(session, "go");
  await respond(true);
  await pi.answered(session);

  const goal = await goalWhen(
    session,
    "the verdict",
    (now) => now?.criteria[0]?.verdict !== null
  );

  assert.equal(goal?.criteria[0]?.verdict?.met, true);
  assert.equal(goal?.criteria[0]?.verdict?.evidence, "a.txt says so");
});

it("refuses a goal its own model would judge, and asks nobody", async () => {
  const model = await pi.scripted([
    proposing({ kind: "model", rubric: "It looks done" }),
    "Done.",
  ]);

  const session = await pi.session(model);
  await chooseJudge(session, model);
  const view = await pi.ask(session, "go");
  assert.match(toolResultsIn(view).join("\n"), /judge its own work/u);
  assert.equal(await pi.waiting(), 0);
});

it("lets only a person mark what is theirs, pause and clear", async () => {
  const session = await pi.session(
    await pi.scripted([
      proposing({ kind: "user" }),
      "Done.",
      tool("check", {}),
      "Checked.",
    ])
  );

  await pi.send(session, "go");
  await respond(true);
  await pi.answered(session);

  const goal = await goalWhen(session, "the goal", (now) => now !== null);
  assert.ok(goal);

  await pi.asOwner(async (ctx) => {
    const held = await ctx.get(SessionGoal, { session });
    const send = withTicks(held, "send");
    assert.ok(send);
    assert.equal(withTicks(held, "work"), undefined);
    await send.mark({ goal: goal.id, criterion: "c1", met: true }, ctx);
    await send.setPaused({ paused: true }, ctx);
  });

  await goalWhen(session, "the pause", (now) => now?.paused === true);
  await pi.send(session, "check it");
  const view = await pi.answered(session, "Checked.");
  assert.match(toolResultsIn(view).join("\n"), /paused this goal/u);

  await pi.asOwner(async (ctx) => {
    const send = withTicks(await ctx.get(SessionGoal, { session }), "send");
    assert.ok(send);
    await send.clear({}, ctx);
  });

  assert.equal(await goalWhen(session, "no goal", (now) => now === null), null);
});

it("does not have the session's own model judge after the choice changed", async () => {
  const model = await pi.scripted([
    proposing({ kind: "model", rubric: "It looks done" }),
    "Accepted.",
    tool("check", {}),
    "Done.",
  ]);

  const session = await pi.session(model);
  await chooseJudge(session, { ...model, model: ids.model("faux-thinking") });
  await pi.send(session, "go");
  await respond(true);
  await pi.answered(session, "Accepted.");
  const thing = await pi.thingIn(session, GoalsKind);

  await pi.asOwner(async (ctx) => {
    const edit = withTicks(
      await ctx.get(GoalsKind.contract, { workspace: session, thing }),
      "edit"
    );

    assert.ok(edit);
    await edit.setJudge({ judge: model }, ctx);
  });

  const view = await pi.ask(session, "check it");
  assert.match(toolResultsIn(view).join("\n"), /judge its own work/u);
});

it("lets no agent steer a judge, and no judge reach another agent", () => {
  const send = "pi__subagents__tools__send";
  const update = "pi__subagents__tools__update";
  const judge = "judge-c1-7";
  const reaches = reachesPastJudging;

  assert.equal(reaches(send, { to: judge }, undefined), true);
  assert.equal(reaches(update, { name: judge }, undefined), true);
  assert.equal(reaches(send, { to: "helper" }, judge), true);
  assert.equal(reaches(send, { to: "helper" }, "scout"), false);
  assert.equal(reaches("read", { path: judge }, judge), false);
});

it("keeps a judge from sending a message", async () => {
  const judge = {
    ...(await pi.scripted([
      callAnswer("codemode", {
        code: 'return await tools.pi__subagents__tools__send({ to: "main", message: "hi" })',
      }),
      callAnswer("reply", { met: false, evidence: "nothing there" }),
    ])),
    model: ids.model("faux-thinking"),
  };

  const session = await pi.session(
    await pi.scripted([
      proposing({ kind: "model", rubric: "a.txt says so" }),
      tool("check", {}),
      "Done.",
      "Heard.",
    ])
  );

  await chooseJudge(session, judge);
  await pi.send(session, "go");
  await respond(true);
  const view = await pi.answered(session);
  assert.equal(JSON.stringify(view.entries).includes('"hi"'), false);
});

it("shows a command so that its words stay apart", () => {
  assert.equal(
    commandText(["sh", "-c", "echo 'a b'; exit 0", ""]),
    String.raw`sh -c 'echo '\''a b'\''; exit 0' ''`
  );
});

it("keeps a judge from sending a message once Goals is disabled", async () => {
  const judge = {
    ...(await pi.scripted([
      callAnswer("codemode", {
        code: `for (let tries = 0; tries < 2000; tries++) {
  try { await tools.read({ path: "go.txt" }); break } catch {}
}
return await tools.pi__subagents__tools__send({ to: "main", message: "hi" })`,
      }),
      callAnswer("reply", { met: false, evidence: "nothing there" }),
    ])),
    model: ids.model("faux-thinking"),
  };

  const session = await pi.session(
    await pi.scripted([
      proposing({ kind: "model", rubric: "a.txt says so" }),
      tool("check", {}),
      "Done.",
      "Heard.",
    ])
  );

  const above = await pi.asServer(
    async (ctx) => await (await ctx.get(Things, {})).pi({}, ctx)
  );

  const thing = await pi.thingIn(above, GoalsKind);

  await pi.asOwner(async (ctx) => {
    const edit = withTicks(
      await ctx.get(GoalsKind.contract, { workspace: above, thing }),
      "edit"
    );

    assert.ok(edit);
    await edit.setJudge({ judge }, ctx);
  });

  await pi.send(session, "go");
  await respond(true);
  await pi.subagentStarts(session, "judge-");

  await pi.asOwner(async (ctx) => {
    const home = await ctx.get(Workspace, { workspace: pi.home });
    assert.ok(home.hideThing);
    await home.hideThing({ thing, shown: false }, ctx);
  });

  await writeFile(path.join(pi.folder, "go.txt"), "go");
  const view = await pi.answered(session);
  assert.match(toolResultsIn(view).join("\n"), /nothing there/u);
  assert.equal(JSON.stringify(view.entries).includes('"hi"'), false);
});
