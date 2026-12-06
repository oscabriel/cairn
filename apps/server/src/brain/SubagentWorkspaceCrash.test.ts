import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  ApprovalId,
  ConversationId as ConversationIdOf,
  ProjectId,
  ThreadId,
} from "@cairn/protocol/Ids";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Ref,
  Result,
  Scope,
  Stream,
} from "effect";

import { eventuallySome as waitFor, testLimit } from "../EventuallyTestKit.ts";
import { Git } from "../git/Git.ts";
import { isolateGitEnvironment } from "../git/GitTestKit.ts";
import { repairChildWorkspacesAtBoot } from "../subagents/ChildWorkspaceRepair.ts";
import {
  Subagents,
  subagentsExtension,
  workspaceAccess,
} from "../subagents/Subagents.ts";
import type { ChildWorkspaceAccess } from "../subagents/SubagentTasks.ts";
import { DEFAULT_TOOL_OPTIONS } from "../subagents/SubagentTools.ts";
import { ChildWorkspaces } from "../workspaces/ChildWorkspaces.ts";
import type { PreparedChildWorkspace } from "../workspaces/ChildWorkspaces.ts";
import {
  cairnWorktrees,
  hasBranch,
  makeRepo,
  orphansOf,
  workspacesAt,
} from "../workspaces/ChildWorkspacesTestKit.ts";
import { ChildWorkspaceStore } from "../workspaces/ChildWorkspaceStore.ts";
import { Brain } from "./Brain.ts";
import { BrainConfig } from "./BrainConfig.ts";
import { brainExtensions } from "./BrainTestKit.ts";
import { durable, durableRunner } from "./Durable.ts";
import { FauxModels, FAUX_MODEL } from "./FauxModels.ts";
import { HarnessSeam } from "./HarnessSeam.ts";
import type { HarnessEvent } from "./HarnessSeam.ts";
import { PiDurableHarness } from "./PiDurableHarness.ts";
import { piConversationId } from "./PiIds.ts";
import { ChildDoc, SubagentsDoc } from "./SubagentDocs.ts";
import { NO_SUBAGENT_FAULTS } from "./SubagentFaults.ts";

isolateGitEnvironment();

const PARENT = ThreadId.make("0190f0c0-0000-7000-8000-000000000170");

const SPAWN_RESPONSES = [
  fauxAssistantMessage(
    fauxToolCall(
      "subagent_spawn",
      {
        description: "Fix the readme",
        brief: "Fix the typo in README.md.",
        isolation: "worktree",
      },
      { id: "call_1" }
    ),
    { stopReason: "toolUse" }
  ),
  fauxAssistantMessage("Waiting for Go."),
];

const RESUMED_RESPONSES = [
  fauxAssistantMessage("Fixed."),
  fauxAssistantMessage("Noted."),
];

const eventWhere = <A>(
  events: Ref.Ref<ReadonlyArray<HarnessEvent>>,
  pick: (event: HarnessEvent) => Option.Option<A>
) =>
  waitFor(
    Effect.map(Ref.get(events), (all) => Option.firstSomeOf(all.map(pick)))
  );

const brainAt = (
  dataDir: string,
  access: (workspaces: ChildWorkspaceAccess) => ChildWorkspaceAccess
) =>
  PiDurableHarness.layer.pipe(
    Layer.provide(
      brainExtensions({
        subagents: Layer.effect(
          Subagents,
          Effect.gen(function* () {
            const workspaces = workspaceAccess(
              yield* ChildWorkspaces,
              yield* Effect.context()
            );

            return Subagents.of({
              extension: subagentsExtension(
                NO_SUBAGENT_FAULTS,
                access(workspaces),
                yield* durableRunner,
                DEFAULT_TOOL_OPTIONS
              ),
            });
          })
        ),
      })
    ),
    Layer.provideMerge(
      FauxModels.layer({
        tokensPerSecond: 4000,
        settings: { retry: { enabled: false } },
      })
    ),
    Layer.provideMerge(workspacesAt(dataDir)),
    Layer.provide(BrainConfig.layerFrom(dataDir))
  );

const collect = Effect.gen(function* () {
  const seam = yield* HarnessSeam;
  const events = yield* Ref.make<ReadonlyArray<HarnessEvent>>([]);

  yield* seam.events.pipe(
    Stream.runForEach((event) => Ref.update(events, (all) => [...all, event])),
    Effect.forkScoped
  );

  return events;
});

const childrenIn = (events: ReadonlyArray<HarnessEvent>) =>
  events.flatMap((event) =>
    Predicate.isTagged(event, "ThreadEnsured") && Option.isSome(event.parent)
      ? [event]
      : []
  );

describe("a crash between a child's worktree and its creating commit", () => {
  it.live(
    "the boot repair leaves no orphan, and the resumed brief starts the child once in that worktree",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() =>
          realpathSync(mkdtempSync(path.join(tmpdir(), "cairn-crash-")))
        ),
        (dir) =>
          Effect.gen(function* () {
            const repo = yield* makeRepo(dir);
            const dataDir = path.join(dir, "data");

            const prepared =
              yield* Deferred.make<
                Result.Result<PreparedChildWorkspace, string>
              >();

            const letGo = yield* Deferred.make<never, Error>();
            const run = Effect.runPromiseWith(Context.empty());

            const crashAfterPrepare = (
              workspaces: ChildWorkspaceAccess
            ): ChildWorkspaceAccess => ({
              prepare: async (input) => {
                const result = await workspaces.prepare(input);

                await run(Deferred.succeed(prepared, result));

                return await run(Deferred.await(letGo));
              },
            });

            const scope = yield* Scope.make();

            const first = yield* Effect.gen(function* () {
              const context = yield* Layer.buildWithScope(
                brainAt(dataDir, crashAfterPrepare),
                scope
              );

              return yield* Effect.gen(function* () {
                const seam = yield* HarnessSeam;
                const brain = yield* Brain;
                const { faux } = yield* FauxModels;
                const events = yield* collect;

                faux.setResponses([...SPAWN_RESPONSES]);

                yield* brain.resume;

                yield* seam.ensureThread({
                  threadId: PARENT,
                  projectId: ProjectId.make("crash"),
                  model: FAUX_MODEL,
                  thinkingLevel: "off",
                  cwd: repo,
                  instructions: Option.none(),
                  runtimeMode: "full-access",
                });

                yield* seam.submit(PARENT, {
                  requestId: "r1",
                  content: [{ type: "text", text: "delegate it" }],
                  entry: Option.none(),
                  whenBusy: "followUp",
                });

                const brief = yield* eventWhere(events, (event) =>
                  Predicate.isTagged(event, "RuntimeRequestUpdated") &&
                  event.kind === "brief" &&
                  event.status === "pending"
                    ? Option.some(event.id)
                    : Option.none()
                );

                yield* seam.respond(PARENT, ApprovalId.make(brief), {
                  decision: "accept",
                  reason: Option.none(),
                  answers: Option.none(),
                  launch: Option.none(),
                });

                const made = Result.getOrThrow(yield* Deferred.await(prepared));

                return {
                  made,
                  children: childrenIn(yield* Ref.get(events)).length,
                };
              }).pipe(Effect.provideContext(context));
            }).pipe(Effect.orDie);

            yield* Effect.forkChild(
              Effect.sleep(Duration.millis(200)).pipe(
                Effect.andThen(
                  Deferred.fail(
                    letGo,
                    new Error("abandoned at the crash point")
                  )
                )
              )
            );
            yield* Scope.close(scope, Exit.void);

            const worktree = Option.getOrThrow(first.made.worktree);

            assert.strictEqual(first.children, 0);

            yield* Effect.gen(function* () {
              const context = yield* Layer.build(
                brainAt(dataDir, (workspaces) => workspaces)
              );

              yield* Effect.gen(function* () {
                const brain = yield* Brain;
                const { faux } = yield* FauxModels;
                const store = yield* ChildWorkspaceStore;
                const events = yield* collect;

                faux.setResponses([...RESUMED_RESPONSES]);

                assert.deepStrictEqual(yield* cairnWorktrees(repo, dataDir), [
                  first.made.cwd,
                ]);
                assert.strictEqual((yield* store.listOpen).length, 1);

                yield* repairChildWorkspacesAtBoot;

                assert.deepStrictEqual(yield* store.listOpen, []);
                assert.deepStrictEqual(
                  yield* cairnWorktrees(repo, dataDir),
                  []
                );
                assert.isFalse(yield* hasBranch(repo, worktree.branch));
                assert.deepStrictEqual(yield* orphansOf(repo, dataDir), []);

                yield* brain.resume;

                const child = yield* eventWhere(events, (event) =>
                  Predicate.isTagged(event, "ThreadEnsured") &&
                  Option.isSome(event.parent)
                    ? Option.some(event)
                    : Option.none()
                );

                yield* eventWhere(events, (event) =>
                  Predicate.isTagged(event, "SubagentUpdated") &&
                  event.child === child.threadId &&
                  event.status === "settled"
                    ? Option.some(true)
                    : Option.none()
                );

                const { harness } = yield* brain.session;

                const record = yield* durable("test.read", async (read) => {
                  const conversation = piConversationId(child.conversationId);

                  const link = await harness.snapshot(
                    ChildDoc,
                    conversation,
                    read
                  );

                  const registry = await harness.snapshot(
                    SubagentsDoc,
                    piConversationId(
                      ConversationIdOf.make(link?.parentConversationId ?? 0)
                    ),
                    read
                  );

                  return Object.values(registry?.items ?? {});
                });

                assert.strictEqual(
                  childrenIn(yield* Ref.get(events)).length,
                  1
                );
                assert.strictEqual(record.length, 1);
                assert.strictEqual(record[0]?.worktree?.path, worktree.path);
                assert.strictEqual(
                  record[0]?.worktree?.branch,
                  worktree.branch
                );

                assert.deepStrictEqual(yield* cairnWorktrees(repo, dataDir), [
                  worktree.path,
                ]);

                const rows = yield* store.listOpen;

                assert.strictEqual(rows.length, 1);
                assert.strictEqual(rows[0]?.worktreePath, worktree.path);
                assert.deepStrictEqual(yield* orphansOf(repo, dataDir), []);
              }).pipe(Effect.provideContext(context));
            }).pipe(Effect.scoped, Effect.orDie);
          }).pipe(
            Effect.provide(Layer.mergeAll(Git.layer, NodeServices.layer))
          ),
        (dir) =>
          Effect.sync(() => {
            rmSync(dir, { recursive: true, force: true });
          })
      ),
    testLimit(60_000)
  );
});
