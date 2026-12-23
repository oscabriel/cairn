import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import type {
  RequestId,
  SessionId,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  isChordError,
  Request,
  withTicks,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import type { HookApi } from "@earendil-works/pi-roam/v1/worker";

import {
  appears,
  context,
  TestPi,
  toolResultsIn,
} from "../../../tools/roam-kit.ts";
import { waitForAnswer } from "../answer.ts";
import { PermissionsKind, ToolApproval } from "../contract.ts";
import type { PermissionMode } from "../modes.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let pi: TestPi;

beforeEach(async () => {
  pi = await TestPi.open([ROOT]);
});

afterEach(async () => {
  await pi.close();
});

const made = (name: string): boolean => existsSync(path.join(pi.folder, name));

const bash = (command: string): string => callAnswer("bash", { command });

const permissionsIn = async (
  workspace: WorkspaceId,
  mode: PermissionMode
): Promise<void> => {
  await pi.asServer(async (ctx) => {
    await makeThing(
      await ctx.get(Things, {}),
      PermissionsKind,
      {
        workspace,
        name: "Permissions",
        input: { mode },
        by: { kind: "person", person: pi.owner.person },
      },
      ctx
    );
  });
};

const sessionWith = async (
  mode: PermissionMode | undefined,
  script: ReadonlyArray<string>
): Promise<SessionId> => {
  const session = await pi.session(await pi.scripted(script));

  if (mode !== undefined) {
    await permissionsIn(session, mode);
  }

  return session;
};

const setMode = async (
  workspace: WorkspaceId,
  to: PermissionMode
): Promise<void> => {
  const thing = await pi.thingIn(workspace, PermissionsKind);

  await pi.asOwner(async (ctx) => {
    const edit = withTicks(
      await ctx.get(PermissionsKind.contract, { workspace, thing }),
      "edit"
    );

    assert.ok(edit);
    await edit.setMode({ to }, ctx);
  });
};

const answer = async (
  request: RequestId,
  allow: boolean,
  remember = false
): Promise<void> => {
  await pi.asOwner(async (ctx) => {
    const asked = await ctx.get(Request, { request });
    assert.ok(asked.answer);
    await asked.answer({ answer: { allow, remember } }, ctx);
  });
};

it("runs everything without asking until a mode is chosen", async () => {
  const session = await sessionWith(undefined, [bash("touch a.txt"), "Done."]);
  await pi.ask(session, "go");

  assert.ok(made("a.txt"));
  assert.equal(await pi.waiting(), 0);
});

it("holds a supervised command until a person allows it, across a restart", async () => {
  const session = await sessionWith("supervised", [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(ToolApproval.name);
  assert.equal(made("a.txt"), false);

  await pi.restart();
  await answer(request, true);
  await pi.answered(session);
  assert.ok(made("a.txt"));
});

it("does not run a declined command", async () => {
  const session = await sessionWith("supervised", [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  await answer(await pi.asked(ToolApproval.name), false);
  const view = await pi.answered(session);

  assert.equal(made("a.txt"), false);
  assert.match(toolResultsIn(view).join("\n"), /declined this/u);
});

it("remembers a tool for the session until its mode changes", async () => {
  const session = await sessionWith("supervised", [
    bash("touch a.txt"),
    bash("touch b.txt"),
    "Done.",
    bash("touch c.txt"),
    "Again.",
  ]);

  await pi.send(session, "go");
  await answer(await pi.asked(ToolApproval.name), true, true);
  await pi.answered(session);
  assert.ok(made("a.txt") && made("b.txt"));

  await setMode(session, "auto-accept-edits");
  await pi.send(session, "more");
  const request = await pi.asked(ToolApproval.name);
  assert.equal(made("c.txt"), false);

  await answer(request, true);
  await pi.answered(session, "Again.");
  assert.ok(made("c.txt"));
});

it("refuses changes in read only and asks nobody", async () => {
  const session = await sessionWith("read-only", [
    callAnswer("write", { path: "a.txt", content: "a" }),
    bash("touch b.txt"),
    "Done.",
  ]);

  const view = await pi.ask(session, "go");

  assert.equal(made("a.txt") || made("b.txt"), false);
  assert.equal(await pi.waiting(), 0);
  assert.match(toolResultsIn(view).join("\n"), /read only/u);
});

it("lets edits through and still asks about commands in auto-accept edits", async () => {
  const session = await sessionWith("auto-accept-edits", [
    callAnswer("write", { path: "a.txt", content: "a" }),
    bash("touch b.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(ToolApproval.name);
  assert.ok(made("a.txt"));
  assert.equal(made("b.txt"), false);

  await answer(request, true);
  await pi.answered(session);
  assert.ok(made("b.txt"));
});

it("asks about a call a script makes", async () => {
  const session = await sessionWith("supervised", [
    callAnswer("codemode", {
      code: 'return await tools.bash({ command: "touch a.txt" })',
    }),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(ToolApproval.name);
  assert.equal(made("a.txt"), false);

  await answer(request, true);
  await pi.answered(session);
  assert.ok(made("a.txt"));
});

it("runs a parked command once the mode allows it and withdraws the question", async () => {
  const session = await sessionWith("supervised", [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  await pi.asked(ToolApproval.name);
  await setMode(session, "full-access");
  await pi.answered(session);

  assert.ok(made("a.txt"));
  assert.equal(await pi.waiting(), 0);
});

it("refuses a parked command once the mode is read only", async () => {
  const session = await sessionWith("supervised", [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  await pi.asked(ToolApproval.name);
  await setMode(session, "read-only");
  await pi.answered(session);

  assert.equal(made("a.txt"), false);
  assert.equal(await pi.waiting(), 0);
});

it("asks about a subagent's command", async () => {
  const helper = await pi.scripted([bash("touch a.txt"), "Touched."]);

  const spawn = {
    name: "helper",
    task: "touch it",
    once: true,
    model: helper,
  };

  const session = await sessionWith("supervised", [
    callAnswer("codemode", {
      code: `return await tools.pi__subagents__tools__spawn(${JSON.stringify(spawn)})`,
    }),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(ToolApproval.name);
  assert.equal(made("a.txt"), false);

  await answer(request, true);
  await pi.answered(session);
  assert.ok(made("a.txt"));
});

it("blocks a waiting command when its session moves to another folder", async () => {
  const session = await sessionWith("supervised", [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  const request = await pi.asked(ToolApproval.name);
  await pi.moveTo(session, "elsewhere");
  await answer(request, true).catch(() => {});
  const view = await pi.answered(session);

  assert.equal(made("a.txt") || made("elsewhere/a.txt"), false);
  assert.match(toolResultsIn(view).join("\n"), /where it runs, changed/u);
  assert.equal(await pi.waiting(), 0);
});

it("does not bring back what was allowed before the mode changed and returned", async () => {
  const session = await sessionWith("supervised", [
    bash("touch a.txt"),
    "Done.",
    bash("touch b.txt"),
    "Again.",
  ]);

  await pi.send(session, "go");
  await answer(await pi.asked(ToolApproval.name), true, true);
  await pi.answered(session);
  await setMode(session, "read-only");
  await setMode(session, "supervised");

  await pi.send(session, "more");
  const request = await pi.asked(ToolApproval.name);
  assert.equal(made("b.txt"), false);
  await answer(request, true);
  await pi.answered(session, "Again.");
});

it("keeps a session's own agents from removing its permissions", async () => {
  const session = await sessionWith("supervised", ["Done."]);
  await pi.ask(session, "go");
  const thing = await pi.thingIn(session, PermissionsKind);

  await pi.asAgents(session, async (ctx) => {
    const here = await ctx.get(Workspace, { workspace: session });
    assert.ok(here.removeThing);

    await assert.rejects(here.removeThing({ thing }, ctx), (error) =>
      isChordError(error, "forbidden")
    );
  });
});

it("asks nobody where a person disabled permissions", async () => {
  const session = await sessionWith(undefined, [bash("touch a.txt"), "Done."]);
  const above = await pi.asServer(
    async (ctx) => await (await ctx.get(Things, {})).pi({}, ctx)
  );

  await setMode(above, "supervised");
  const thing = await pi.thingIn(above, PermissionsKind);

  await pi.asOwner(async (ctx) => {
    const home = await ctx.get(Workspace, { workspace: pi.home });
    assert.ok(home.hideThing);
    await home.hideThing({ thing, shown: false }, ctx);
  });

  await pi.ask(session, "go");
  assert.ok(made("a.txt"));
});

it("runs a waiting command once its session gets a mode of its own that allows it", async () => {
  const above = await pi.asServer(
    async (ctx) => await (await ctx.get(Things, {})).pi({}, ctx)
  );

  await setMode(above, "supervised");
  const session = await sessionWith(undefined, [bash("touch a.txt"), "Done."]);
  await pi.send(session, "go");
  await pi.asked(ToolApproval.name);
  await permissionsIn(session, "full-access");
  await pi.answered(session);
  assert.ok(made("a.txt"));
  assert.equal(await pi.waiting(), 0);
});

it("wakes a waiting command when its mode changes long after everyone left", async () => {
  const session = await sessionWith("supervised", [
    bash("touch a.txt"),
    "Done.",
  ]);

  await pi.send(session, "go");
  await pi.asked(ToolApproval.name);
  await pi.restart();
  await pi.idles();
  await setMode(session, "full-access");
  await appears("a.txt", () => made("a.txt"));
});

it("gives up on an answer that never reaches the waiting command", async () => {
  const kept = new Map<string, unknown>();
  let now = 1000;

  const api = {
    now: () => now,
    memo: async (name: string, value: unknown) => {
      kept.set(name, kept.get(name) ?? value);

      return kept.get(name);
    },
  } as unknown as HookApi;

  const wait = async (status: string) =>
    await waitForAnswer(
      { request: "asked" as RequestId, status },
      api,
      context
    );

  assert.ok("signals" in ((await wait("open")).sleep ?? {}));
  assert.ok("until" in ((await wait("resolved")).sleep ?? {}));
  now += 60_000;
  assert.ok("until" in ((await wait("unknown")).sleep ?? {}));
  assert.match((await wait("resolved")).block ?? "", /Make the call again/u);
});
