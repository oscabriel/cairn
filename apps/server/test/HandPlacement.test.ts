import { mkdirSync, readdirSync, rmdirSync, symlinkSync } from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { runOnHand } from "@cairn/domain/RunOnHand";
import { STAY_TEXT } from "@cairn/harness/hands/HandTexts";
import { describe, expect, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Fiber,
  Option,
  Predicate,
  Schedule,
  Schema,
} from "effect";

import { bearer, eventually, postJson, send, withApi } from "./EndToEndKit.ts";
import {
  answer,
  assign,
  CAPTAIN,
  captainCalls,
  childrenOf,
  comeBack,
  handWorld,
  loseAfterCheck,
  noticesOf,
  settled,
  stubLines,
  textsOf,
  trustByHand,
  waitingFor,
} from "./HandKit.ts";
import type { HandWorld, ToolArgs } from "./HandKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(120_000);

const urlFor = (world: HandWorld, child: ThreadId, tail: string) =>
  `${world.brain.server.baseUrl}/api/threads/${child}/${tail}`;

const codeOf = (body: unknown): unknown =>
  Predicate.hasProperty(body, "code") ? body.code : undefined;

const Ticket = Schema.Struct({ ticket: Schema.String });

const terminalFrames = Effect.fnUntraced(function* (
  world: HandWorld,
  child: ThreadId
) {
  const reply = yield* postJson(
    `${world.brain.server.baseUrl}/api/auth/ws-ticket`,
    {},
    bearer(world.device.token)
  );
  const { ticket } = yield* Schema.decodeUnknownEffect(Ticket)(reply.body);
  const frames: Array<string> = [];

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const socket = new WebSocket(
        `${world.brain.server.wsUrl}/api/threads/${child}/terminals/1?ticket=${ticket}`
      );

      socket.addEventListener("message", (event) => {
        frames.push(String(event.data));
      });
      socket.addEventListener("close", () => {
        frames.push("closed");
      });

      return socket;
    }),
    (socket) =>
      Effect.sync(() => {
        socket.close();
      })
  );

  return yield* eventually(
    "the terminal to close",
    Effect.sync(() => [...frames]),
    (seen) => seen.includes("closed")
  );
}, Effect.scoped);

const spawnWith = (world: HandWorld, args: ToolArgs) =>
  captainCalls(world, "subagent_spawn", {
    title: "Work",
    task: "stub say hello",
    hand: "mac",
    hand_folder: world.machine.work,
    ...args,
  });

describe("where a thread on a hand works", () => {
  it.live(
    "gives this brain's files, changes, terminal and checkpoints no folder of its own for it",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const root = path.join(path.dirname(world.machine.work), "project");
        const child = yield* assign(world, [
          "stub free echo made > made.txt",
          "stub say done",
        ]);

        yield* settled(world, child);

        const headers = bearer(world.device.token);
        const files = yield* send(urlFor(world, child, "files/list"), {
          headers,
        });
        const changes = yield* send(
          urlFor(world, child, "changes?scope=commits"),
          { headers }
        );
        const captures = yield* withApi(
          world.brain,
          world.device.token,
          (api) => api.ChangedFilesView.get(child)
        );

        const frames = yield* terminalFrames(world, child);

        expect({
          files: { status: files.status, code: codeOf(files.body) },
          changes: changes.status,
        }).toStrictEqual({
          files: { status: 409, code: "no_folder" },
          changes: 409,
        });
        expect(frames.join("\n")).not.toContain('"Attached"');
        expect(
          (captures?.turns ?? []).filter(
            ({ capture }) => capture._tag === "Captured"
          )
        ).toStrictEqual([]);
        expect(readdirSync(root)).toStrictEqual([]);
        expect(readdirSync(world.machine.work)).toContain("made.txt");
      }),
    LIMIT
  );

  it.live(
    "starts nothing on a hand that cannot keep what was asked",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const refusals: ReadonlyArray<readonly [ToolArgs, string]> = [
          [{ hand: "attic" }, 'The hands registered: "mac".'],
          [{ mode: "read-only" }, "not supported on a hand yet"],
          [{ done_when: "true" }, "done_when runs on this brain"],
          [{ model: "faux/faux-1" }, "runs on the model set up there"],
          [{ workspace: "worktree" }, "makes no worktrees"],
          [{ max_tokens: 1000 }, "to a budget"],
          [{ output_schema: { type: "object" } }, "has no submit_result"],
        ];

        for (const [args, text] of refusals) {
          expect(yield* spawnWith(world, args)).toContain(text);
        }

        yield* spawnWith(world, { hand_folder: "work" });
        expect(yield* childrenOf(world)).toHaveLength(0);
        expect(stubLines(world.machine)).toHaveLength(0);
      }),
    LIMIT
  );

  it.live(
    "names the folder's trust for each run, so Codex records none, and grants none the hand's user has not",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const sub = path.join(machine.work, "sub");

        yield* Effect.sync(() => {
          mkdirSync(sub);
        });

        const child = yield* assign(world, ["stub say one"], {
          hand_folder: sub,
        });

        yield* settled(world, child);
        yield* trustByHand(machine, machine.work, "trusted");
        yield* captainCalls(world, "subagent_send", {
          thread_id: child,
          message: "stub say two",
        });
        yield* settled(world, child, "hand-run-2");

        expect(
          ["thread/start", "thread/resume"].map((event) =>
            stubLines(machine, event).map(({ config }) => config)
          )
        ).toStrictEqual([
          [{ projects: { [sub]: { trust_level: "untrusted" } } }],
          [{ projects: { [sub]: { trust_level: "trusted" } } }],
        ]);
      }),
    LIMIT
  );

  it.live(
    "starts no second subagent in a folder where this brain has one at work",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const first = yield* assign(world, ["stub run echo hold"]);
        const waiting = yield* waitingFor(world, first, "echo hold");
        const refused = yield* spawnWith(world, {
          hand_folder: world.machine.work,
        });

        yield* answer(world, first, waiting, "decline");
        yield* settled(world, first);

        const after = yield* assign(world, ["stub say next"]);

        yield* settled(world, after);
        expect(refused).toContain("in “Work on the mac”, and a hand runs one");
        expect(refused).not.toContain(first);
        expect(refused).toContain("so no subagent was started");
        expect(refused.endsWith(STAY_TEXT)).toBeTruthy();
        expect(yield* childrenOf(world)).toHaveLength(2);
      }),
    LIMIT
  );

  it.live(
    "says nothing was started when the hand finds another run in the folder, or the folder gone",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const first = yield* assign(world, ["stub run echo hold"], {
          title: "First in",
        });
        const alias = path.join(world.machine.dir, "alias");

        yield* waitingFor(world, first, "echo hold");
        yield* Effect.sync(() => {
          symlinkSync(world.machine.work, alias);
        });

        const second = yield* assign(world, ["stub say intruder"], {
          hand_folder: alias,
        });
        const refused = yield* settled(world, second);
        const status = yield* captainCalls(world, "subagent_status", {});
        const gone = path.join(world.machine.dir, "gone");

        yield* Effect.sync(() => {
          mkdirSync(gone);
        });
        yield* loseAfterCheck(world.machine);

        const third = yield* assign(world, ["stub say nowhere"], {
          hand_folder: gone,
        });

        yield* Effect.sync(() => {
          rmdirSync(gone);
        });
        yield* comeBack(world.machine);

        const missing = yield* settled(world, third);

        expect(
          [refused, missing].map(({ run }) =>
            Option.getOrNull(
              Option.flatMap(runOnHand(run), ({ ending }) => ending)
            )
          )
        ).toStrictEqual(["never_started", "never_started"]);

        const told = Option.getOrThrow(refused.run.errorDetail);

        expect(told).toContain(
          `Another run, “First in”, is working in ${alias}`
        );
        expect(
          [told, ...(yield* noticesOf(world, second))].join("\n")
        ).not.toContain(first);
        expect(status).toContain("nothing was started");
        expect(stubLines(world.machine, "turn")).toHaveLength(1);
      }),
    LIMIT
  );

  it.live(
    "runs the brief first, however early the user writes",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const early = Schedule.spaced(Duration.millis(1));
        const eager = yield* Effect.forkChild(
          childrenOf(world).pipe(
            Effect.repeat({
              until: (found) => found.length > 0,
              schedule: early,
            }),
            Effect.flatMap(([child]) =>
              Effect.raceAll(
                Array.from({ length: 6 }, () =>
                  postJson(
                    urlFor(world, child ?? CAPTAIN, "messages"),
                    { text: "stub say eager" },
                    bearer(world.device.token)
                  ).pipe(
                    Effect.repeat({
                      until: ({ status }) => status !== 409,
                      schedule: early,
                    })
                  )
                )
              )
            )
          )
        );
        const child = yield* assign(world, ["stub say brief"]);

        yield* Fiber.join(eager);
        yield* settled(world, child, "hand-run-2");
        expect(
          stubLines(world.machine, "turn").map(({ text }) => text)
        ).toStrictEqual(["stub say brief", "stub say eager"]);
      }),
    LIMIT
  );

  it.live(
    "takes the user's own message between runs and refuses it during one",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, ["stub run echo hold"]);
        const say = (body: ToolArgs) =>
          postJson(
            urlFor(world, child, "messages"),
            body,
            bearer(world.device.token)
          );

        yield* waitingFor(world, child, "echo hold");

        const busy = yield* say({ text: "stub say now" });

        expect([busy.status, codeOf(busy.body)]).toStrictEqual([
          409,
          "thread_busy",
        ]);
        yield* captainCalls(world, "subagent_stop", { thread_id: child });
        yield* settled(world, child);

        const again = yield* say({ text: "", continue: true });

        const taken = yield* say({ text: "stub say from you" });

        expect([again.status, taken.status]).toStrictEqual([409, 202]);

        const second = yield* settled(world, child, "hand-run-2");

        expect(second.run.activity).toBe("idle");
        expect(
          stubLines(world.machine, "turn").map(({ text }) => text)
        ).toStrictEqual(["stub run echo hold", "stub say from you"]);
        expect(
          (yield* textsOf(world, child)).filter(
            ({ text }) => text === "stub say from you"
          )
        ).toHaveLength(1);
      }),
    LIMIT
  );
});
