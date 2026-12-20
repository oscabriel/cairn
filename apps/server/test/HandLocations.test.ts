import { mkdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";

import { RecordRunState, Thread } from "@cairn/domain/aggregates/Thread";
import { HANDS_CLEAR_FOLDER_PATH } from "@cairn/domain/HandRequests";
import { RunId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { SUBAGENT_LOCATIONS_TOOL } from "@cairn/domain/SubagentTools";
import { Title } from "@cairn/domain/Types";
import type { SpawnSubagentRequest } from "@cairn/harness/tools/SubagentTools";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";

import { eventually } from "./EndToEndKit.ts";
import {
  assign,
  CAPTAIN,
  captainCalls,
  childrenOf,
  comeBack,
  goOffline,
  HAND,
  handWorld,
  machinesOf,
  PROJECT,
  handsPost,
  refuseLinks,
  registerFolder,
  sayOfLogin,
  settled,
  stubLines,
  threadState,
} from "./HandKit.ts";
import type { HandWorld, ToolArgs } from "./HandKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(120_000);

const STAY =
  "Do not move this work to this brain or to another machine unless the user says so.";

const spawnHere = (world: HandWorld, args: ToolArgs = {}) =>
  captainCalls(world, "subagent_spawn", {
    title: "Work",
    task: "stub say hello",
    hand: HAND,
    ...args,
  });

const folderOf = (world: HandWorld, child: ThreadId) =>
  Effect.map(threadState(world, child), (thread) =>
    Option.match(thread, {
      onNone: () => null,
      onSome: ({ workspace }) =>
        workspace._tag === "HandFolder" ? workspace.folder : workspace._tag,
    })
  );

const foldersUsed = (world: HandWorld) =>
  stubLines(world.machine).flatMap(({ event, config }) =>
    event === "thread/start" || event === "thread/resume"
      ? [JSON.stringify(config)]
      : []
  );

describe("where the captain may send work", () => {
  it.live(
    "works in the project's folder on the hand, and in another only when one is named",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const other = path.join(world.machine.dir, "other");

        yield* Effect.sync(() => {
          mkdirSync(other);
        });
        yield* registerFolder(world);

        const said = yield* spawnHere(world);
        const children = yield* eventually(
          "the hand thread",
          childrenOf(world),
          (found) => found.length > 0
        );
        const child = Option.getOrThrow(Option.fromUndefinedOr(children[0]));

        yield* settled(world, child);

        const named = yield* assign(world, ["stub say there"], {
          hand_folder: other,
        });

        yield* settled(world, named);
        yield* registerFolder(world, other);
        yield* captainCalls(world, "subagent_send", {
          thread_id: child,
          message: "stub say again",
        });
        yield* settled(world, child, "hand-run-2");

        expect(said).toContain(`in ${world.machine.work} on mac,`);
        expect(said).toContain("Cairn does not sync them");
        expect([
          yield* folderOf(world, child),
          yield* folderOf(world, named),
        ]).toStrictEqual([world.machine.work, other]);
        expect(
          foldersUsed(world).map((config) =>
            config.includes(realpathSync(other)) ? "other" : "work"
          )
        ).toStrictEqual(["work", "other", "work"]);
      }),
    LIMIT
  );

  it.live(
    "starts nothing, here or there, when the work cannot run where it was sent",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const gone = path.join(machine.dir, "gone");
        const said = new Map<string, string>();
        const note = (key: string, args: ToolArgs = {}) =>
          Effect.map(spawnHere(world, args), (text) => said.set(key, text));

        yield* note("unknown hand", { hand: "attic" });
        yield* note("no folder");
        yield* note("missing folder", { hand_folder: gone });
        yield* note("a file", {
          hand_folder: path.join(machine.work, "README"),
        });
        yield* Effect.sync(() => {
          mkdirSync(gone);
        });
        yield* registerFolder(world, gone);
        yield* Effect.sync(() => {
          rmSync(gone, { recursive: true });
        });
        yield* note("registered folder gone");
        yield* registerFolder(world);
        yield* sayOfLogin(machine, "signed_out");
        yield* note("signed out");
        yield* sayOfLogin(machine, "garbled");
        yield* note("cannot tell");
        yield* sayOfLogin(machine, "signed_in");
        yield* refuseLinks(machine, "Host key verification failed.");
        yield* note("untrusted");
        yield* goOffline(machine);
        yield* note("unreachable");

        const expected: ReadonlyArray<readonly [string, string]> = [
          ["unknown hand", "Settings under Machines"],
          ["no folder", 'The project "Hands" has no folder registered'],
          ["missing folder", "does not exist there"],
          ["a file", "is not a folder there"],
          ["registered folder gone", "the folder registered for this project"],
          ["signed out", "Codex is signed out there"],
          ["cannot tell", "could not tell"],
          ["untrusted", "does not trust it"],
          ["unreachable", "cannot be reached over SSH"],
        ];

        for (const [key, text] of expected) {
          expect(said.get(key)).toContain(text);
          expect(said.get(key)).toContain("o subagent was started");
          expect(said.get(key)?.trimEnd().endsWith(STAY)).toBeTruthy();
        }

        expect(yield* childrenOf(world)).toHaveLength(0);
        expect(stubLines(machine)).toHaveLength(0);
      }),
    LIMIT
  );

  it.live(
    "starts one run however often the same call is made, even after the project's folder there changes",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const other = path.join(world.machine.dir, "other");
        const request = {
          parentThreadId: CAPTAIN,
          childThreadId: ThreadId.make("subagent-hand-once"),
          commandId: RequestId.make("subagent-spawn:subagent-hand-once"),
          title: Title.make("Once"),
          task: "stub say hello",
          model: Option.none(),
          workspace: "project",
          place: Option.some({ hand: HAND, folder: Option.none() }),
          mode: Option.none(),
          budget: Option.none(),
          doneWhen: Option.none(),
        } satisfies SpawnSubagentRequest;

        yield* Effect.sync(() => {
          mkdirSync(other);
        });
        yield* registerFolder(world);
        yield* world.brain.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads.send(
              new RecordRunState({
                threadId: CAPTAIN,
                runId: RunId.make("run-captain"),
                report: { _tag: "Started", at: yield* DateTime.now },
              })
            );
          })
        );

        yield* Effect.all(
          [world.brain.ops.spawn(request), world.brain.ops.spawn(request)],
          { concurrency: 2 }
        );

        yield* settled(world, request.childThreadId);
        yield* registerFolder(world, other);
        yield* goOffline(world.machine);

        const late = yield* world.brain.ops.spawn(request);

        expect(late.status).toBe("already_started");
        expect(late.place).toStrictEqual(
          Option.some({
            _tag: "HandFolder",
            hand: HAND,
            folder: world.machine.work,
          })
        );
        expect(yield* childrenOf(world)).toHaveLength(1);
        expect(stubLines(world.machine, "turn")).toHaveLength(1);
      }),
    LIMIT
  );

  it.live(
    "refuses a folder with no hand",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const said = yield* captainCalls(world, "subagent_spawn", {
          title: "Work",
          task: "stub say hello",
          hand_folder: world.machine.work,
        });

        expect(said).toContain("no hand was passed");
        expect(yield* childrenOf(world)).toHaveLength(0);
      }),
    LIMIT
  );

  it.live(
    "lists this brain and each hand with what is known now",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;

        yield* registerFolder(world);

        const ready = yield* captainCalls(world, SUBAGENT_LOCATIONS_TOOL, {});

        yield* handsPost(world, HANDS_CLEAR_FOLDER_PATH, {
          name: HAND,
          projectId: PROJECT,
        });
        yield* goOffline(machine);

        const fresh = yield* captainCalls(world, SUBAGENT_LOCATIONS_TOOL, {});

        expect(
          [
            "- This brain",
            `the project's folder is ${path.join(machine.dir, "project")}`,
            `- mac, hand "mac": this project's folder there is ${machine.work} (a git checkout, on main when it was registered). It is ready.`,
            "Codex: ready, 0.179.0.",
            "choosing a model",
            "never copies or syncs",
          ].filter((fact) => !ready.includes(fact))
        ).toStrictEqual([]);
        expect(fresh).toContain(
          "no folder is registered for this project there"
        );
        expect((yield* machinesOf(world)).hands[0]?.hand).toMatchObject({
          status: { reach: "reachable" },
        });
        yield* comeBack(machine);
      }),
    LIMIT
  );

  it.live(
    "checks a hand it has not checked before it says anything of it",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();

        yield* goOffline(world.machine);

        const said = yield* captainCalls(world, SUBAGENT_LOCATIONS_TOOL, {});

        expect(said).toContain("unavailable: it cannot be reached over SSH");
        expect(said).not.toContain("It is ready");
      }),
    LIMIT
  );
});
