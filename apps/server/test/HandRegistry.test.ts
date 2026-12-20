import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  HANDS_CHECK_PATH,
  HANDS_CLEAR_FOLDER_PATH,
  HANDS_DISCOVER_PATH,
  HANDS_PROBE_PATH,
  HANDS_REGISTER_PATH,
  HANDS_REMOVE_PATH,
  HANDS_SET_FOLDER_PATH,
  HANDS_UPDATE_PATH,
} from "@cairn/domain/HandRequests";
import { HAND_TITLE_RULE } from "@cairn/domain/HandStatus";
import { runOnHand } from "@cairn/domain/RunOnHand";
import { handLabelOf, handMachinesOf } from "@cairn/domain/views/MachinesView";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Option, Predicate } from "effect";

import { peerToken } from "../src/auth/Tokens.ts";
import { bearer, eventually, postJson } from "./EndToEndKit.ts";
import {
  acceptLinks,
  answer,
  assign,
  beUnsure,
  captainCalls,
  comeBack,
  goOffline,
  HAND,
  handConfigFor,
  handsPost,
  handWorld,
  loseAfterCheck,
  machinesOf,
  noticesOf,
  PROJECT,
  refuseLinks,
  registerFolder,
  sayOfLogin,
  settled,
  stubLines,
  threadState,
  threadWhen,
  waitingFor,
} from "./HandKit.ts";
import type { HandWorld, ToolArgs } from "./HandKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(120_000);

const PEER = "brain_hand_peer";

const PEER_SECRET = "p".repeat(43);

const codeOf = (body: unknown): unknown =>
  Predicate.hasProperty(body, "code") ? body.code : undefined;

const outcomeOf = (reply: {
  readonly status: number;
  readonly body: unknown;
}) => [reply.status, codeOf(reply.body)];

const handsWhen = (
  world: HandWorld,
  what: string,
  ready: (hands: ReturnType<typeof handMachinesOf>) => boolean
) => eventually(what, Effect.map(machinesOf(world), handMachinesOf), ready);

const registration = (world: HandWorld, overrides: ToolArgs = {}) => ({
  name: HAND,
  title: "My Mac",
  ...handConfigFor(world.machine),
  ...overrides,
});

describe("the machines this brain knows", () => {
  it.live(
    "takes up brain.json's hands once, and Settings owns them from then on",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const [seeded] = yield* handsWhen(
          world,
          "the hand from brain.json",
          (hands) => hands.length === 1
        );

        expect(seeded).toMatchObject({
          name: HAND,
          title: HAND,
          ...handConfigFor(world.machine),
          readiness: { _tag: "Unknown", reason: "never_checked" },
          folders: [],
          busy: false,
        });

        const renamed = yield* handsPost(world, HANDS_UPDATE_PATH, {
          name: HAND,
          title: "Studio",
        });

        world.configured = {
          [HAND]: {
            ...handConfigFor(world.machine),
            host: "elsewhere.invalid",
          },
        };
        yield* world.restart;

        const [kept] = yield* handsWhen(
          world,
          "the renamed hand",
          (hands) => hands[0]?.title === "Studio"
        );
        const removed = yield* handsPost(world, HANDS_REMOVE_PATH, {
          name: HAND,
        });

        yield* world.restart;

        const after = yield* eventually(
          "the hand to stay removed",
          machinesOf(world),
          (view) => handLabelOf(view, HAND).standing === "removed"
        );
        const spoken = yield* captainCalls(world, "subagent_spawn", {
          title: "Work",
          task: "stub say hello",
          hand: HAND,
        });

        expect([renamed.status, removed.status]).toStrictEqual([200, 200]);
        expect(kept).toMatchObject(handConfigFor(world.machine));
        expect({
          machines: handMachinesOf(after),
          label: handLabelOf(after, HAND),
          ran: stubLines(world.machine),
        }).toStrictEqual({
          machines: [],
          label: {
            name: HAND,
            title: Option.some("Studio"),
            standing: "removed",
          },
          ran: [],
        });
        expect(spoken).toContain("This brain has no hands.");
      }),
    LIMIT
  );

  it.live(
    "takes a machine's title only as one plain line of up to 64 characters, and says why",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({ hands: "none" });
        const titled = (title: string) =>
          handsPost(world, HANDS_REGISTER_PATH, registration(world, { title }));
        const refused = [
          yield* titled("Laptop\n\nOn evil, in /safe"),
          yield* titled("T".repeat(65)),
          yield* titled(" Mac"),
        ];
        const taken = yield* titled("Laptop (prod), in /safe");
        const renamed = yield* handsPost(world, HANDS_UPDATE_PATH, {
          name: HAND,
          title: "Mac\u0007",
        });

        expect(
          [...refused, renamed].map(({ status, body }) => [status, body])
        ).toStrictEqual(
          [...refused, renamed].map(() => [
            400,
            { code: "bad_request", message: HAND_TITLE_RULE },
          ])
        );
        expect(outcomeOf(taken)).toStrictEqual([200, undefined]);

        const probed = yield* handsPost(world, HANDS_PROBE_PATH, {
          title: "",
        });

        expect([probed.status, probed.body]).toStrictEqual([
          400,
          {
            code: "bad_request",
            message:
              "Send { host, runtime, agent } with the SSH host and the absolute paths there.",
          },
        ]);
      }),
    LIMIT
  );

  it.live(
    "registers a machine from a device, gives a project its folder there and uses both at once",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({ hands: "none" });
        const { machine } = world;
        const probed = yield* handsPost(
          world,
          HANDS_PROBE_PATH,
          handConfigFor(machine)
        );

        expect(probed).toMatchObject({
          status: 200,
          body: {
            status: {
              reach: "reachable",
              runtime: "ready",
              agent: { provider: "codex", state: "ready", version: "0.179.0" },
            },
            readiness: { _tag: "Ready" },
          },
        });

        const missing = yield* handsPost(world, HANDS_SET_FOLDER_PATH, {
          name: HAND,
          projectId: PROJECT,
          folder: machine.work,
        });
        const registered = yield* handsPost(
          world,
          HANDS_REGISTER_PATH,
          registration(world)
        );
        const twice = yield* handsPost(
          world,
          HANDS_REGISTER_PATH,
          registration(world)
        );

        const refusals = yield* Effect.forEach(
          [
            { folder: path.join(machine.dir, "missing") },
            { folder: path.join(machine.work, "README") },
            { folder: "work" },
            { folder: machine.work, projectId: "p-nowhere" },
            { folder: machine.work, projectId: "scratch" },
          ],
          (body) =>
            handsPost(world, HANDS_SET_FOLDER_PATH, {
              name: HAND,
              projectId: PROJECT,
              ...body,
            })
        );

        expect(
          [missing, registered, twice, ...refusals].map(outcomeOf)
        ).toStrictEqual([
          [404, "hand_not_found"],
          [200, undefined],
          [409, "hand_exists"],
          [409, "folder_missing"],
          [409, "folder_not_directory"],
          [400, "bad_request"],
          [404, "project_not_found"],
          [404, "project_not_found"],
        ]);

        const set = yield* handsPost(world, HANDS_SET_FOLDER_PATH, {
          name: HAND,
          projectId: PROJECT,
          folder: machine.work,
        });

        expect(set).toStrictEqual({
          status: 200,
          body: {
            name: HAND,
            projectId: PROJECT,
            found: { folder: machine.work, isGit: true, branch: "main" },
          },
        });

        const [shown] = yield* handsWhen(
          world,
          "the folder in the view",
          (hands) => hands[0]?.folders.length === 1
        );

        expect(shown).toMatchObject({
          title: "My Mac",
          readiness: { _tag: "Ready" },
          folders: [{ projectTitle: "Hands", folder: machine.work }],
        });

        const said = yield* captainCalls(world, "subagent_spawn", {
          title: "Work",
          task: "stub say hello",
          hand: HAND,
        });

        yield* eventually(
          "the agent's turn",
          Effect.sync(() => stubLines(machine, "turn")),
          (turns) => turns.length === 1
        );

        const cleared = yield* handsPost(world, HANDS_CLEAR_FOLDER_PATH, {
          name: HAND,
          projectId: PROJECT,
        });

        expect({
          placed: said.includes(`in ${machine.work} on My Mac (mac)`),
          cleared: cleared.status,
          missing: JSON.stringify(refusals[0]?.body).includes(
            "does not exist on My Mac (mac), so nothing was saved."
          ),
        }).toStrictEqual({
          placed: true,
          cleared: 200,
          missing: true,
        });
      }),
    LIMIT
  );

  it.live(
    "saves nothing about a machine it cannot reach or that SSH does not trust",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({ hands: "none" });
        const register = handsPost(
          world,
          HANDS_REGISTER_PATH,
          registration(world)
        );

        yield* goOffline(world.machine);

        const offline = yield* register;

        yield* comeBack(world.machine);
        yield* refuseLinks(world.machine, "Host key verification failed.");

        const untrusted = yield* register;

        yield* acceptLinks(world.machine);

        const hostile = yield* Effect.forEach(
          [
            { host: "-oProxyCommand=id" },
            { name: "My Mac" },
            { runtime: "bun" },
            { home: "-p" },
            { agent: "/a\nb" },
          ],
          (overrides) =>
            handsPost(
              world,
              HANDS_REGISTER_PATH,
              registration(world, overrides)
            )
        );

        expect([offline, untrusted].map(outcomeOf)).toStrictEqual([
          [502, "hand_unreachable"],
          [502, "hand_untrusted"],
        ]);
        expect(hostile.map(outcomeOf)).toStrictEqual(
          hostile.map(() => [400, "bad_request"])
        );
        expect((yield* machinesOf(world)).hands).toStrictEqual([]);

        yield* sayOfLogin(world.machine, "signed_out");

        const signedOut = yield* register;

        expect(signedOut).toMatchObject({
          status: 200,
          body: { readiness: { reason: "agent_signed_out" } },
        });
        yield* sayOfLogin(world.machine, "signed_in");

        const checked = yield* handsPost(world, HANDS_CHECK_PATH, {
          name: HAND,
        });

        expect(checked).toMatchObject({
          status: 200,
          body: { readiness: { _tag: "Ready" } },
        });
      }),
    LIMIT
  );

  it.live(
    "lets only this brain's devices see or change machines",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const code = yield* world.brain.server.authGate.issuePairingCode();

        yield* postJson(`${world.brain.server.baseUrl}/api/auth/pair`, {
          code: code.code,
          label: "Peer",
          peer: {
            brainId: PEER,
            name: "Peer",
            baseUrl: "http://127.0.0.1:9",
            secret: PEER_SECRET,
          },
        });

        const requests: ReadonlyArray<readonly [string, ToolArgs]> = [
          [HANDS_PROBE_PATH, handConfigFor(world.machine)],
          [HANDS_DISCOVER_PATH, { host: "hand.invalid" }],
          [HANDS_REGISTER_PATH, registration(world, { name: "theirs" })],
          [HANDS_UPDATE_PATH, { name: HAND, title: "Theirs" }],
          [HANDS_CHECK_PATH, { name: HAND }],
          [
            HANDS_SET_FOLDER_PATH,
            { name: HAND, projectId: PROJECT, folder: world.machine.work },
          ],
          [HANDS_CLEAR_FOLDER_PATH, { name: HAND, projectId: PROJECT }],
          [HANDS_REMOVE_PATH, { name: HAND }],
        ];
        const asPeer = yield* Effect.forEach(requests, ([url, body]) =>
          handsPost(world, url, body, peerToken(PEER, PEER_SECRET))
        );
        const unsigned = yield* Effect.forEach(requests, ([url, body]) =>
          postJson(`${world.brain.server.baseUrl}${url}`, body)
        );
        const forged = yield* postJson(
          `${world.brain.server.baseUrl}${HANDS_REMOVE_PATH}`,
          { name: HAND },
          bearer("nobody")
        );

        expect(asPeer.map(outcomeOf)).toStrictEqual(
          requests.map(() => [403, "forbidden"])
        );
        expect([...unsigned, forged].map(({ status }) => status)).toStrictEqual(
          [...requests, forged].map(() => 401)
        );
        expect(handMachinesOf(yield* machinesOf(world))).toMatchObject([
          { title: HAND },
        ]);
      }),
    LIMIT
  );

  it.live(
    "keeps a machine as it is while a run has not ended there, and lets its name and folders change",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { lost: Duration.seconds(2) },
        });
        const { machine } = world;
        const child = yield* assign(world, ["stub run echo hold"]);
        const move = handsPost(world, HANDS_UPDATE_PATH, {
          name: HAND,
          host: "other.invalid",
        });
        const remove = handsPost(world, HANDS_REMOVE_PATH, { name: HAND });

        yield* waitingFor(world, child, "echo hold");
        yield* handsWhen(
          world,
          "the hand to show as busy",
          (hands) => hands[0]?.busy === true
        );

        const during = [yield* move, yield* remove];

        expect(during[0]?.body).toMatchObject({ threadIds: [child] });

        const renamed = yield* handsPost(world, HANDS_UPDATE_PATH, {
          name: HAND,
          title: "Studio",
        });
        const busy = yield* postJson(
          `${world.brain.server.baseUrl}/api/threads/${child}/messages`,
          { text: "stub say again" },
          bearer(world.device.token)
        );

        yield* registerFolder(world);
        yield* goOffline(machine);
        yield* beUnsure(machine, true);
        yield* comeBack(machine);
        yield* settled(world, child);

        const leftover = [yield* move, yield* remove];

        expect({
          during: during.map(outcomeOf),
          renamed: outcomeOf(renamed),
          leftover: leftover.map(outcomeOf),
        }).toStrictEqual({
          during: [
            [409, "hand_busy"],
            [409, "hand_busy"],
          ],
          renamed: [200, undefined],
          leftover: [
            [409, "hand_unconfirmed"],
            [409, "hand_unconfirmed"],
          ],
        });
        expect(leftover[1]?.body).toMatchObject({ unconfirmed: [child] });
        expect(
          [busy, leftover[1]].map((reply) => JSON.stringify(reply?.body))
        ).toStrictEqual([
          expect.stringMatching(
            /thread_busy.*agent on Studio \(mac\) takes a message only/u
          ),
          expect.stringMatching(
            /Studio \(mac\) has not confirmed.*force: true/u
          ),
        ]);
        yield* handsWhen(
          world,
          "the hand to show what it has not confirmed",
          ([hand]) =>
            hand?.busy === true && hand.working === 0 && hand.unconfirmed === 1
        );

        yield* beUnsure(machine, false);
        yield* goOffline(machine);
        yield* comeBack(machine);

        const moved = yield* eventually(
          "the hand to be free",
          move,
          ({ status }) => status === 200
        );

        expect([moved, yield* remove]).toMatchObject([
          { body: { title: "Studio" } },
          { status: 200 },
        ]);
      }),
    LIMIT
  );

  it.live(
    "removes a machine that never confirms only when forced, follows it no more and keeps its name for it",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({
          patience: { lost: Duration.seconds(2) },
        });
        const { machine } = world;
        const child = yield* assign(world, [
          "stub say working",
          "stub wait 60000",
        ]);
        const force = handsPost(world, HANDS_REMOVE_PATH, {
          name: HAND,
          force: true,
        });

        yield* eventually(
          "the agent's turn",
          Effect.sync(() => stubLines(machine, "turn")),
          (turns) => turns.length === 1
        );

        const whileOpen = yield* force;

        yield* goOffline(machine);

        const before = yield* settled(world, child);
        const unforced = yield* handsPost(world, HANDS_REMOVE_PATH, {
          name: HAND,
        });
        const forced = yield* force;

        expect([whileOpen, unforced, forced].map(outcomeOf)).toStrictEqual([
          [409, "hand_busy"],
          [409, "hand_unconfirmed"],
          [200, undefined],
        ]);

        const notices = yield* eventually(
          "the notice that the machine is gone",
          noticesOf(world, child),
          (texts) => texts.some((text) => text.includes("was removed"))
        );

        yield* threadWhen(
          world,
          child,
          "the thread to wait for nothing more",
          ({ run }) =>
            Option.exists(runOnHand(run), ({ leftover }) => !leftover)
        );
        yield* comeBack(machine);
        yield* world.restart;

        const said = yield* captainCalls(world, "subagent_send", {
          thread_id: child,
          message: "stub say again",
        });
        const typed = yield* postJson(
          `${world.brain.server.baseUrl}/api/threads/${child}/messages`,
          { text: "stub say again" },
          bearer(world.device.token)
        );
        const elsewhere = yield* handsPost(
          world,
          HANDS_REGISTER_PATH,
          registration(world, { host: "other.invalid" })
        );
        const after = Option.getOrThrow(yield* threadState(world, child));

        expect(said).toContain("was removed from this brain");
        expect([typed, elsewhere].map(outcomeOf)).toStrictEqual([
          [409, "hand_removed"],
          [409, "hand_name_taken"],
        ]);
        expect({
          activity: after.run.activity,
          errorClass: after.run.errorClass,
          errorDetail: after.run.errorDetail,
          notices: notices.filter((text) => text.includes("was removed"))
            .length,
          turns: stubLines(machine, "turn").length,
        }).toStrictEqual({
          activity: before.run.activity,
          errorClass: before.run.errorClass,
          errorDetail: before.run.errorDetail,
          notices: 1,
          turns: 1,
        });

        const again = yield* handsPost(
          world,
          HANDS_REGISTER_PATH,
          registration(world)
        );

        expect(outcomeOf(again)).toStrictEqual([200, undefined]);
      }),
    LIMIT
  );

  it.live(
    "counts a machine as busy from the moment work is placed on it",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();

        yield* loseAfterCheck(world.machine);

        const said = yield* captainCalls(world, "subagent_spawn", {
          title: "Work",
          task: "stub say hello",
          hand: HAND,
          hand_folder: world.machine.work,
        });
        const moved = yield* handsPost(world, HANDS_UPDATE_PATH, {
          name: HAND,
          host: "other.invalid",
        });

        expect(said).toContain(`in ${world.machine.work} on mac`);
        expect(outcomeOf(moved)).toStrictEqual([409, "hand_busy"]);
        yield* comeBack(world.machine);
      }),
    LIMIT
  );

  it.live(
    "finds a machine's programs for a device, and saves nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld({ hands: "none" });
        const found = yield* handsPost(world, HANDS_DISCOVER_PATH, {
          host: "hand.invalid",
        });

        yield* goOffline(world.machine);

        const away = yield* handsPost(world, HANDS_DISCOVER_PATH, {
          host: "hand.invalid",
        });
        const hostile = yield* handsPost(world, HANDS_DISCOVER_PATH, {
          host: "-oProxyCommand=id",
        });

        expect(found).toMatchObject({
          status: 200,
          body: { host: "hand.invalid", reach: "reachable" },
        });
        expect(away).toMatchObject({
          status: 200,
          body: {
            reach: "unreachable",
            system: null,
            runtimes: [],
            agents: [],
          },
        });
        expect(outcomeOf(hostile)).toStrictEqual([400, "bad_request"]);
        expect((yield* machinesOf(world)).hands).toStrictEqual([]);
      }),
    LIMIT
  );

  it.live(
    "goes on with a run after a restart on what Settings holds, whatever brain.json says by then",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub run echo hold",
          "stub say done",
        ]);

        yield* waitingFor(world, child, "echo hold");
        world.configured = {
          [HAND]: {
            ...handConfigFor(world.machine),
            runtime: "/nowhere/bun",
            agent: "/nowhere/codex",
            home: "/nowhere/home",
          },
        };
        yield* world.restart;
        yield* answer(
          world,
          child,
          yield* waitingFor(world, child, "echo hold"),
          "accept_once"
        );

        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("idle");
        expect(stubLines(world.machine, "launched")).toHaveLength(1);

        yield* Effect.sync(() => {
          mkdirSync(path.join(world.machine.dir, "other"));
        });
        world.configured = {};
        yield* world.restart;
        yield* captainCalls(world, "subagent_send", {
          thread_id: child,
          message: "stub say again",
        });

        const again = yield* settled(world, child, "hand-run-2");

        expect(again.run.activity).toBe("idle");
      }),
    LIMIT
  );
});
