import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import type { Mock } from "node:test";
import { afterEach, beforeEach, it, mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import type { SessionId, SignInId } from "@earendil-works/pi-roam/v1";
import {
  agentTool,
  isChordError,
  Question,
  Request,
  until,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { callAnswer, person, within } from "@earendil-works/pi-roam/v1/testing";

import { context, TestPi } from "../../../tools/roam-kit.ts";
import { MyDevices, Watching } from "../contract.ts";
import { PushStore } from "../store.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PUSH_SERVICE = "https://web.push.apple.com/";

let pi: TestPi;

let sent: Mock<typeof fetch>;

let status: number;

const isPush = (url: Parameters<typeof fetch>[0]): url is string =>
  typeof url === "string" && url.startsWith(PUSH_SERVICE);

const pushes = (): ReadonlyArray<string> =>
  sent.mock.calls.flatMap(({ arguments: [url] }) => (isPush(url) ? [url] : []));

const pushed = async (count: number): Promise<void> => {
  const end = Date.now() + 3000;

  while (pushes().length < count) {
    assert.ok(Date.now() < end, `${count} pushes, had ${pushes().length}`);
    await delay(20);
  }
};

const phone = (name: string) => {
  const ecdh = createECDH("prime256v1");

  return {
    endpoint: `${PUSH_SERVICE}${name}`,
    p256dh: ecdh.generateKeys("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
};

const signUp = async (name: string): Promise<void> => {
  await pi.asOwner(async (ctx) => {
    await (await ctx.get(MyDevices, {})).add(phone(name), ctx);
  });
};

const endpoints = async (): Promise<ReadonlyArray<string>> =>
  await pi.asOwner(async (ctx) => {
    const mine = await ctx.get(MyDevices, {});

    return await until(mine.endpoints, () => true, ctx);
  });

const question = callAnswer("codemode", {
  code: `return await tools.${agentTool(Workspace.name, "ask")}({ question: "Which one?", choices: ["This", "That"] })`,
});

const sessionOf = async (script: ReadonlyArray<string>): Promise<SessionId> =>
  await pi.session(await pi.scripted(script));

beforeEach(async () => {
  pi = await TestPi.open([ROOT]);
  status = 201;

  const real = globalThis.fetch;

  sent = mock.method(
    globalThis,
    "fetch",
    async (...args: Parameters<typeof fetch>) =>
      isPush(args[0]) ? new Response(null, { status }) : await real(...args)
  );
});

afterEach(async () => {
  mock.restoreAll();
  await pi.close();
});

it("tells a phone that a session asks, then that it finished", async () => {
  await signUp("phone");
  const session = await sessionOf([question, "Done.", "Thanks."]);
  await pi.ask(session, "go");
  await pushed(1);
  await delay(1500);
  assert.equal(pushes().length, 1);

  const request = await pi.asked(Question.name);

  await pi.asOwner(async (ctx) => {
    const asked = await ctx.get(Request, { request });
    await asked.answer?.({ answer: { text: "This" } }, ctx);
  });

  await pi.answered(session, "Thanks.");
  await pushed(2);
});

it("tells nobody who has the session in front of them", async () => {
  await signUp("phone");
  const session = await sessionOf(["Done."]);

  await pi.asOwner(async (ctx) => {
    const watching = await ctx.get(Watching, { session });
    await until(watching.seen, (seen) => seen, within("the watch", ctx));
    await pi.ask(session, "go");
    await delay(500);
  });

  assert.deepEqual(pushes(), []);
  await pi.ask(session, "again");
  await pushed(1);
});

it("forgets a phone its push service no longer knows", async () => {
  await signUp("phone");
  status = 410;
  const session = await sessionOf(["Done."]);
  await pi.ask(session, "go");
  await pushed(1);
  await delay(200);

  assert.deepEqual(await endpoints(), []);
});

it("tells no phone whose sign-in ended", async () => {
  await pi.asServer(async (ctx) => {
    await (
      await ctx.get(PushStore, {})
    ).put(
      {
        person: pi.owner.person,
        signIn: "ended" as SignInId,
        subscription: phone("old"),
      },
      ctx
    );
  });

  const session = await sessionOf(["Done."]);
  await pi.ask(session, "go");
  await delay(500);

  assert.deepEqual(pushes(), []);
  assert.deepEqual(await endpoints(), []);
});

it("refuses an address that is no push service", async () => {
  await assert.rejects(
    pi.asOwner(async (ctx) => {
      await (
        await ctx.get(MyDevices, {})
      ).add({ ...phone("x"), endpoint: "https://127.0.0.1/x" }, ctx);
    }),
    (error) => isChordError(error, "invalid")
  );
});

it("lets nobody take over someone else's device by its address", async () => {
  const eve = await person(pi.server, { name: "Eve" }, context);
  const taken = phone("phone");

  await pi.asOwner(async (ctx) => {
    await (await ctx.get(MyDevices, {})).add(taken, ctx);
  });

  const client = await pi.server.client(eve, context);

  await client.root(async (ctx) => {
    await assert.rejects(
      (await ctx.get(MyDevices, {})).add(phone("phone"), ctx),
      (error) => isChordError(error, "invalid")
    );
  }, context);

  assert.deepEqual(await endpoints(), [taken.endpoint]);

  await client.root(async (ctx) => {
    await (await ctx.get(MyDevices, {})).add(taken, ctx);
  }, context);

  assert.deepEqual(await endpoints(), []);
});
