import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import type { RequestId, SessionId } from "@earendil-works/pi-roam/v1";
import {
  isChordError,
  Request,
  until,
  withTicks,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { callAnswer, within } from "@earendil-works/pi-roam/v1/testing";

import { TestPi, toolResultsIn } from "../../../tools/roam-kit.ts";
import { PermissionsKind, ToolApproval } from "../../permissions/contract.ts";
import { BudgetKind, BudgetRaise, SessionSpend } from "../contract.ts";
import type { Limits } from "../line.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PERMISSIONS = fileURLToPath(
  new URL("../../permissions", import.meta.url)
);

let pi: TestPi;

beforeEach(async () => {
  pi = await TestPi.open([ROOT]);
});

afterEach(async () => {
  await pi.close();
});

const budgetAt = async (session: SessionId, limits: Limits): Promise<void> => {
  const thing = await pi.thingIn(session, BudgetKind);

  await pi.asOwner(async (ctx) => {
    const edit = withTicks(
      await ctx.get(BudgetKind.contract, { workspace: session, thing }),
      "edit"
    );

    assert.ok(edit);
    await edit.setLimits(limits, ctx);
  });
};

const made = (name: string): boolean => existsSync(path.join(pi.folder, name));

const bash = (command: string): string => callAnswer("bash", { command });

const sessionWith = async (
  limits: Limits,
  script: ReadonlyArray<string>
): Promise<SessionId> => {
  const session = await pi.session(await pi.scripted(script));

  await pi.asServer(async (ctx) => {
    await makeThing(
      await ctx.get(Things, {}),
      BudgetKind,
      {
        workspace: session,
        name: "Budget",
        input: limits,
        by: { kind: "person", person: pi.owner.person },
      },
      ctx
    );
  });

  return session;
};

const raise = async (request: RequestId): Promise<void> => {
  await pi.asOwner(async (ctx) => {
    const asked = await ctx.get(Request, { request });
    assert.ok(asked.answer);
    await asked.answer({ answer: { raise: "yes" } }, ctx);
  });
};

const refuse = async (request: RequestId): Promise<void> => {
  await pi.asOwner(async (ctx) => {
    const asked = await ctx.get(Request, { request });
    assert.ok(asked.decline);
    await asked.decline({}, ctx);
  });
};

it("shows what a session spent once it answered", async () => {
  const session = await sessionWith({ dollars: 5, tokens: null }, ["Done."]);
  await pi.ask(session, "go");

  const spend = await pi.asOwner(async (ctx) => {
    const watched = await ctx.get(SessionSpend, { session });

    return await until(
      watched.spend,
      (now) => now !== null && now.spent.tokens > 0,
      within("the spend", ctx)
    );
  });

  assert.deepEqual(spend?.standing?.line, { dollars: 5, tokens: null });
});

it("waits at the limit, across a restart, and goes on once raised", async () => {
  const session = await sessionWith({ dollars: null, tokens: 1 }, [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(BudgetRaise.name);
  assert.equal(made("a.txt"), false);

  await pi.restart();
  await raise(request);
  await pi.answered(session);
  assert.ok(made("a.txt"));
});

it("asks once when a script makes several calls", async () => {
  const session = await sessionWith({ dollars: null, tokens: 1 }, [
    callAnswer("codemode", {
      code: 'await Promise.all(["a","b","c"].map((name) => tools.bash({ command: "touch " + name + ".txt" })))',
    }),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(BudgetRaise.name);
  await delay(300);
  assert.equal(await pi.waiting(), 1);

  await raise(request);
  await pi.answered(session);
  assert.ok(made("a.txt") && made("b.txt") && made("c.txt"));
});

it("ends the run when nobody allows more, and asks again on the next message", async () => {
  const session = await sessionWith({ dollars: null, tokens: 1 }, [
    bash("touch a.txt"),
    bash("touch b.txt"),
    "Never reached.",
  ]);

  await pi.send(session, "go");
  await refuse(await pi.asked(BudgetRaise.name));

  const view = await pi.viewWhen(session, "the refusal", (now) =>
    toolResultsIn(now).some((text) => text.includes("budget is spent"))
  );

  assert.equal(made("a.txt"), false);
  assert.equal(toolResultsIn(view).length, 1);

  await pi.send(session, "again");
  await raise(await pi.asked(BudgetRaise.name));
  await pi.answered(session, "Never reached.");
  assert.ok(made("b.txt"));
});

it("asks once for a session whose subagents reach the limit together", async () => {
  const helper = await pi.scripted([bash("touch $RANDOM.sub"), "Touched."]);

  const code = `return await Promise.all(["one", "two"].map((name) =>
    tools.pi__subagents__tools__spawn({ name, task: "touch it", once: true, model: ${JSON.stringify(helper)} })))`;

  const session = await sessionWith({ dollars: null, tokens: 1 }, [
    callAnswer("codemode", { code }),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(BudgetRaise.name);
  await delay(300);
  assert.equal(await pi.waiting(), 1);
  await raise(request);

  const over = (async (): Promise<undefined> => {
    await pi.answered(session);
  })();

  for (;;) {
    const next = await Promise.race([over, pi.asked(BudgetRaise.name)]);

    if (next === undefined) {
      break;
    }

    assert.equal(await pi.waiting(), 1);
    await raise(next);
  }
});

it("raises from the limits that hold when a person says yes", async () => {
  const session = await sessionWith({ dollars: null, tokens: 1 }, [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(BudgetRaise.name);
  await budgetAt(session, { dollars: null, tokens: 2 });
  await delay(700);
  await raise(request);
  await pi.answered(session);

  const spend = await pi.asOwner(async (ctx) => {
    const watched = await ctx.get(SessionSpend, { session });

    return await until(
      watched.spend,
      (now) => (now?.standing?.line.tokens ?? 0) > 2,
      within("the raised line", ctx)
    );
  });

  assert.equal((spend?.standing?.line.tokens ?? 0) % 2, 0);
});

it("keeps a session's own agents from removing its budget", async () => {
  const session = await sessionWith({ dollars: 5, tokens: null }, ["Done."]);
  const thing = await pi.thingIn(session, BudgetKind);

  await pi.asAgents(session, async (ctx) => {
    const here = await ctx.get(Workspace, { workspace: session });
    assert.ok(here.removeThing);
    await assert.rejects(here.removeThing({ thing }, ctx), (error) =>
      isChordError(error, "forbidden")
    );
  });
});

const parkedAtLimit = async (): Promise<SessionId> => {
  const session = await sessionWith({ dollars: null, tokens: 1 }, [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  await pi.asked(BudgetRaise.name);

  return session;
};

it("goes on and closes the question once the limit no longer holds", async () => {
  const session = await parkedAtLimit();
  await budgetAt(session, { dollars: null, tokens: 9_000_000 });
  await pi.answered(session);
  assert.ok(made("a.txt"));
  assert.equal(await pi.waiting(), 0);
});

it("goes on and closes the question once the budget is removed", async () => {
  const session = await parkedAtLimit();
  const thing = await pi.thingIn(session, BudgetKind);

  await pi.asOwner(async (ctx) => {
    const here = await ctx.get(Workspace, { workspace: session });
    assert.ok(here.removeThing);
    await here.removeThing({ thing }, ctx);
  });

  await pi.answered(session);
  assert.ok(made("a.txt"));
  assert.equal(await pi.waiting(), 0);
});

it("raises once for each yes, also when the call then waits for something else", async () => {
  await pi.close();
  pi = await TestPi.open([ROOT, PERMISSIONS]);

  const session = await sessionWith({ dollars: null, tokens: 1 }, [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.asServer(async (ctx) => {
    await makeThing(
      await ctx.get(Things, {}),
      PermissionsKind,
      {
        workspace: session,
        name: "Permissions",
        input: { mode: "supervised" },
        by: { kind: "person", person: pi.owner.person },
      },
      ctx
    );
  });

  await pi.send(session, "go");
  await raise(await pi.asked(BudgetRaise.name));
  const request = await pi.asked(ToolApproval.name);
  await budgetAt(session, { dollars: null, tokens: 2 });

  await pi.asOwner(async (ctx) => {
    const asked = await ctx.get(Request, { request });
    await asked.answer?.({ answer: { allow: true, remember: false } }, ctx);
  });

  const view = await pi.viewWhen(session, "the refusal", (now) =>
    toolResultsIn(now).some((text) => text.includes("Make the call again"))
  );

  assert.equal(made("a.txt"), false);
  assert.equal(toolResultsIn(view).length, 1);
});
