import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { RequestId, SessionId } from "@earendil-works/pi-roam/v1";
import {
  idOf,
  Request,
  ThingsList,
  until,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { callAnswer, within } from "@earendil-works/pi-roam/v1/testing";

import { TestPi, toolResultsIn } from "../../../tools/roam-kit.ts";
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

const sessionWith = async (
  mode: PermissionMode | undefined,
  script: ReadonlyArray<string>
): Promise<SessionId> => {
  const session = await pi.session(await pi.scripted(script));

  if (mode !== undefined) {
    await pi.asServer(async (ctx) => {
      await makeThing(
        await ctx.get(Things, {}),
        PermissionsKind,
        {
          workspace: session,
          name: "Permissions",
          input: { mode },
          by: { kind: "person", person: pi.owner.person },
        },
        ctx
      );
    });
  }

  return session;
};

const setMode = async (
  session: SessionId,
  to: PermissionMode
): Promise<void> => {
  await pi.asOwner(async (ctx) => {
    const { list } = await ctx.get(ThingsList, {
      workspace: session,
      kind: PermissionsKind.name,
      from: "",
    });

    const { rows } = await until(
      list,
      (now) => now.rows.some((row) => row.from === null),
      within("the session's mode", ctx)
    );

    const row = rows.find((each) => each.from === null);
    const thing = row === undefined ? undefined : idOf(PermissionsKind, row);
    assert.ok(thing !== undefined);

    const edit = withTicks(
      await ctx.get(PermissionsKind.contract, { workspace: session, thing }),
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
