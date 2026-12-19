import { existsSync } from "node:fs";
import path from "node:path";

import { SetPermissions } from "@cairn/domain/aggregates/Thread";
import type { ThreadId } from "@cairn/domain/Ids";
import type { PermissionMode } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Exit } from "effect";

import { eventually, withApi } from "./EndToEndKit.ts";
import {
  answer,
  approvalNow,
  assign,
  captainCalls,
  dropLinks,
  handWorld,
  noticesOf,
  pendingOf,
  requestedOf,
  settled,
  stubLines,
  textsOf,
  threadWhen,
  waitingFor,
} from "./HandKit.ts";
import type { HandWorld } from "./HandKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(120_000);

const choose = (world: HandWorld, child: ThreadId, mode: PermissionMode) =>
  withApi(world.brain, world.device.token, (api) =>
    api.SetPermissions(
      new SetPermissions({ threadId: child, permissions: { mode, allow: [] } })
    )
  );

describe("approvals on a hand", () => {
  it.live(
    "keeps a request waiting over a dropped connection and a brain restart, and runs the command once it is accepted",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub run echo approved > approved.txt",
          "stub say finished",
        ]);
        const made = path.join(world.machine.work, "approved.txt");
        const before = yield* waitingFor(world, child, "echo approved");

        yield* dropLinks(world.machine);
        yield* world.restart;
        yield* Effect.sleep(Duration.seconds(2));
        yield* dropLinks(world.machine);

        const after = yield* waitingFor(world, child, "echo approved");

        expect(after.approvalId).toBe(before.approvalId);
        expect(yield* pendingOf(world, child)).toHaveLength(1);
        expect(existsSync(made)).toBeFalsy();
        expect(stubLines(world.machine, "ran")).toHaveLength(0);
        yield* answer(world, child, after, "accept_once");

        const thread = yield* settled(world, child);

        expect({
          activity: thread.run.activity,
          made: existsSync(made),
          ran: stubLines(world.machine, "ran").length,
          turns: stubLines(world.machine, "turn").length,
        }).toStrictEqual({ activity: "idle", made: true, ran: 1, turns: 1 });
      }),
    LIMIT
  );

  it.live(
    "does not run a declined command and lets the agent go on",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub run rm -rf .git",
          "stub say went on",
        ]);

        yield* answer(
          world,
          child,
          yield* waitingFor(world, child, "rm -rf .git"),
          "decline"
        );

        const thread = yield* settled(world, child);
        const texts = yield* textsOf(world, child);

        expect(thread.run.activity).toBe("idle");
        expect(existsSync(path.join(world.machine.work, ".git"))).toBeTruthy();
        expect(stubLines(world.machine, "ran")).toHaveLength(0);
        expect(texts.map(({ text }) => text)).toContain(
          "Declined, so it did not run."
        );
        expect(texts.map(({ text }) => text)).toContain("went on");
      }),
    LIMIT
  );

  it.live(
    "asks about every command, and takes no answer that would cover a later one",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub run echo first",
          "stub run echo second",
        ]);
        const first = yield* waitingFor(world, child, "echo first");

        expect(
          Exit.isFailure(
            yield* Effect.exit(answer(world, child, first, "accept_for_thread"))
          )
        ).toBeTruthy();
        expect(stubLines(world.machine, "ran")).toHaveLength(0);
        yield* answer(world, child, first, "accept_once");

        const second = yield* waitingFor(world, child, "echo second");

        expect(second.approvalId).not.toBe(first.approvalId);
        expect(
          stubLines(world.machine, "ran").map(({ command }) => command)
        ).toStrictEqual(["echo first"]);
        yield* answer(world, child, second, "decline");
        yield* settled(world, child);
        expect(stubLines(world.machine, "ran")).toHaveLength(1);
      }),
    LIMIT
  );

  it.live(
    "gives the agent no wider permissions when it asks for them",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, [
          "stub permissions network",
          "stub say still here",
        ]);
        const thread = yield* settled(world, child);

        expect(thread.run.activity).toBe("idle");
        expect(yield* pendingOf(world, child)).toHaveLength(0);
        expect((yield* noticesOf(world, child)).join("\n")).toMatch(
          /permission/iu
        );
        expect(
          stubLines(world.machine, "permitted").map(({ config }) => config)
        ).toStrictEqual([{ permissions: {}, scope: "turn" }]);
      }),
    LIMIT
  );

  it.live.each([
    { mode: "full-access", policy: "on-request", asks: 0 },
    { mode: "auto", policy: "untrusted", asks: 0 },
    { mode: "auto-accept-edits", policy: "untrusted", asks: 0 },
    { mode: "approval-required", policy: "untrusted", asks: 1 },
  ] as const)(
    "starts the agent in $mode with the rule $policy, and asks $asks times about an edit inside the folder",
    ({ mode, policy, asks }) =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(
          world,
          ["stub edit inside.txt text", "stub run echo asked"],
          { mode }
        );

        if (asks > 0) {
          yield* answer(
            world,
            child,
            yield* waitingFor(world, child, "inside.txt"),
            "accept_once"
          );
        }

        yield* answer(
          world,
          child,
          yield* waitingFor(world, child, "echo asked"),
          "accept_once"
        );
        yield* settled(world, child);

        expect(
          stubLines(world.machine, "thread/start").map((line) => line.policy)
        ).toStrictEqual([policy]);
        expect(yield* requestedOf(world, child, "hand_edit")).toBe(asks);
        expect(
          existsSync(path.join(world.machine.work, "inside.txt"))
        ).toBeTruthy();
      }),
    LIMIT
  );

  it.live(
    "says a narrower mode reaches the agent at its next run, and starts that run under it",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, ["stub run echo hold"]);
        const held = yield* waitingFor(world, child, "echo hold");

        yield* choose(world, child, "approval-required");
        yield* eventually(
          "the notice about the next run",
          noticesOf(world, child),
          (texts) => texts.some((text) => text.includes("until its next run"))
        );
        yield* answer(world, child, held, "accept_once");
        yield* settled(world, child);
        yield* captainCalls(world, "subagent_send", {
          thread_id: child,
          message: "stub say next",
        });
        yield* settled(world, child, "hand-run-2");

        expect(
          stubLines(world.machine, "thread/resume").map((line) => line.policy)
        ).toStrictEqual(["untrusted"]);
      }),
    LIMIT
  );

  it.live(
    "stops a run whose thread turns read only, and starts no other",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const child = yield* assign(world, ["stub run echo never"]);
        const held = yield* waitingFor(world, child, "echo never");

        yield* choose(world, child, "read-only");
        yield* threadWhen(
          world,
          child,
          "the run to stop",
          (thread) => thread.run.activity === "stopped"
        );

        const approval = yield* eventually(
          "the request to be withdrawn",
          approvalNow(world, held.approvalId),
          (found) => found._tag === "Requested" && found.status !== "pending"
        );

        expect(approval).toMatchObject({ status: "cancelled" });
        expect(stubLines(world.machine, "ran")).toHaveLength(0);
        expect(
          yield* captainCalls(world, "subagent_send", {
            thread_id: child,
            message: "stub say next",
          })
        ).toContain("is read only now");
      }),
    LIMIT
  );
});
