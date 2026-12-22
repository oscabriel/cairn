import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { RequestLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { BriefText, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { runIdOfTask } from "@cairn/harness/pi/PiHarness";
import type { RunTask } from "@cairn/harness/pi/RunLedger";
import { successorIn } from "@cairn/harness/pi/RunSettlement";
import { READ_FILE } from "@cairn/harness/tools/CodingTools";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";

import {
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  respond,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const SETTLEMENT_LIMIT = testLimit(120_000);

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

const ids = {
  projectId: ProjectId.make("p-e2e-settle-once"),
  threadId: ThreadId.make("t-e2e-settle-once"),
};

const child = ThreadId.make("t-e2e-settle-once-child");

const PARENT_REPLY = "The subagent found DONE.";

type Entries = Effect.Success<ReturnType<Brain["pi"]["readEntries"]>>;

const addProjectThread = (api: CairnClient, root: string) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Settle once"),
      root,
      isScratch: false,
    });
    yield* api.LaunchProjectThread(
      {
        threadId: ids.threadId,
        projectId: ids.projectId,
        launch: {
          title: Option.none(),
          model: Option.some(FAUX_MODEL),
          workspace: projectCheckout,
          modeCeiling: "full-access",
          permissions: { mode: "full-access", allow: [] },
          budget: NO_LIMIT_BUDGET,
        },
      },
      { consistency: "strong" }
    );
  });

const launchChild = (brain: Brain) =>
  brain.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RequestLaunch({
            threadId: child,
            projectId: ids.projectId,
            lineage: Option.some({
              parentThreadId: ids.threadId,
              rootThreadId: ids.threadId,
              relation: "subagent",
            }),
            launch: {
              title: Option.some(Title.make("Check DONE")),
              model: Option.some(FAUX_MODEL),
              workspace: projectCheckout,
              modeCeiling: "full-access",
              permissions: { mode: "full-access", allow: [] },
              budget: NO_LIMIT_BUDGET,
            },
            initialPrompt: Option.some(
              BriefText.make("Read DONE and say whether it is there.")
            ),
            doneWhen: Option.none(),
          })
        )
        .pipe(asSystem("test"));
    })
  );

const settlementRunsFor = (entries: Entries): ReadonlyArray<unknown> =>
  entries.flatMap((entry) => {
    const { data } = entry;

    return entry.kind === NOTE_ENTRY_KIND &&
      Predicate.isObject(data) &&
      data._tag === "Settlement" &&
      data.childThreadId === child
      ? [data.runId]
      : [];
  });

const answerTasksOf = (entries: Entries): ReadonlyArray<number> => [
  ...new Set(
    entries.flatMap((entry) =>
      (entry.model ?? []).some((message) => message.role === "assistant") &&
      entry.byTaskId !== undefined
        ? [Number(entry.byTaskId)]
        : []
    )
  ),
];

const runOf = (detail: ThreadDetail | null) =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread.run)
    : Option.none();

const rests = (detail: ThreadDetail | null): boolean =>
  Option.exists(
    runOf(detail),
    (run) => run.activity !== "working" && run.activity !== "preparing"
  );

const hasText = (entries: Entries, text: string): boolean =>
  entries.some((entry) =>
    (entry.model ?? []).some(
      (message) =>
        message.role === "assistant" &&
        message.content.some(
          (part) => part.type === "text" && part.text === text
        )
    )
  );

describe("a subagent's settlement", () => {
  it.live(
    "reaches the parent once for a turn with a tool round, named by the run that ended it",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-settle-once-");
        const root = path.join(dir, "project");

        mkdirSync(root);
        writeFileSync(path.join(root, "DONE"), "yes\n");

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Settle-once laptop");

        yield* withApi(brain, device.token, (api) =>
          addProjectThread(api, root)
        );
        yield* respond(brain, [
          toolTurn([[READ_FILE, { path: "DONE" }]]),
          textTurn("DONE is there."),
          textTurn(PARENT_REPLY),
        ]);
        yield* launchChild(brain);

        const parentEntries = yield* eventually(
          "the parent to answer the settlement it was woken by",
          brain.pi.readEntries(ids.threadId),
          (entries) =>
            settlementRunsFor(entries).length > 0 &&
            hasText(entries, PARENT_REPLY)
        );
        const settled = yield* withApi(brain, device.token, (api) =>
          Effect.all({
            child: eventually(
              "the child to rest",
              api.ThreadDetailView.get(child),
              rests
            ),
            parent: eventually(
              "the parent to rest",
              api.ThreadDetailView.get(ids.threadId),
              rests
            ),
          })
        );
        const childEntries = yield* brain.pi.readEntries(child);
        const finalParentEntries = yield* brain.pi.readEntries(ids.threadId);

        yield* brain.stop;

        const tasks = answerTasksOf(childEntries);
        const lastRun = Option.map(
          Option.fromUndefinedOr(tasks.at(-1)),
          runIdOfTask
        );

        expect({
          childRuns: tasks.length,
          settlements: settlementRunsFor(finalParentEntries),
          firstSeen: settlementRunsFor(parentEntries),
          childRun: Option.flatMap(runOf(settled.child), (run) => run.runId),
          rested: [settled.child, settled.parent].map((detail) =>
            Option.map(runOf(detail), (run) => run.activity)
          ),
          parentWakes: finalParentEntries.filter((entry) =>
            hasText([entry], PARENT_REPLY)
          ).length,
        }).toStrictEqual({
          childRuns: 2,
          settlements: Option.toArray(lastRun),
          firstSeen: Option.toArray(lastRun),
          childRun: lastRun,
          rested: [Option.some("idle"), Option.some("idle")],
          parentWakes: 1,
        });
      }).pipe(Effect.scoped),
    SETTLEMENT_LIMIT
  );
});

const generation = (
  id: number,
  conversationId: number,
  status: RunTask["status"]
): RunTask => ({
  id,
  conversationId,
  status,
  startedAt: Option.none(),
  endedAt: Option.none(),
  outcome: Option.none(),
});

describe("the commit feed", () => {
  it("names the run that took a conversation over in the commit that ended a run", () => {
    const ended = generation(20, 7, "terminal");
    const next = generation(25, 7, "pending");
    const elsewhere = generation(30, 8, "pending");

    expect({
      handedOver: successorIn([next, ended, elsewhere], ended),
      alone: successorIn([ended, elsewhere], ended),
      earlier: successorIn([generation(12, 7, "pending"), ended], ended),
    }).toStrictEqual({
      handedOver: Option.some(runIdOfTask(25)),
      alone: Option.none(),
      earlier: Option.none(),
    });
  });
});
