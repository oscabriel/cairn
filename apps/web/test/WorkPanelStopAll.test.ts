import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ThreadId } from "@cairn/domain/Ids";
import { openOnHand } from "@cairn/domain/RunOnHand";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { WorkPanelNoDeps } from "../src/features/thread/WorkPanel.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  BRAIN_A,
  detailOf,
  handLine,
  MAC,
  machinesView,
  NO_STEPS,
  ON_MAC,
  RECEIPT,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const CHILD = ThreadId.make("thread-seed-counter");

const button = (name: string) => HtmlLocator.role("button", { name });

const runOf = (activity: ThreadRecord["run"]["activity"]) => ({
  activity,
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
});

const restingParent = threadRecord({ run: runOf("idle") });

const childOf = (fields: Partial<ThreadRecord>) => ({
  threadId: CHILD,
  thread: threadRecord({
    lineage: Option.some({
      parentThreadId: THREAD,
      rootThreadId: THREAD,
      relation: "subagent",
    }),
    title: Option.some("Count the seeds"),
    run: runOf("working"),
    ...fields,
  }),
});

describe("the work panel's Stop all", () => {
  it.effect("says where a subagent runs and that its stop is under way", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS)
        .loaded(
          "detail",
          detailOf(restingParent, {
            children: [
              childOf({
                workspace: ON_MAC,
                run: {
                  ...runOf("working"),
                  onHand: { ...openOnHand(MAC), stop: "requested" },
                },
              }),
            ],
          })
        )
        .loaded("machines", machinesView({ hands: [handLine()] }))
        .expect(HtmlLocator.role("list", { name: "Subagents" }))
        .toHaveText(/^Stopping.*On Potting shed Mac$/u)
        .expect(button("Stop all"))
        .toBeAbsent()
        .expect(button("Stop Count the seeds"))
        .toBeAbsent();
    })
  );

  it.effect("calls a subagent that is done finished, as its note does", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS)
        .loaded(
          "detail",
          detailOf(restingParent, {
            children: [childOf({ run: runOf("idle") })],
          })
        )
        .expect(HtmlLocator.role("list", { name: "Subagents" }))
        .toHaveText(/^Finished/u);
    })
  );

  it.effect(
    "offers Stop all on a resting parent whose subagent works, and stops them both once confirmed",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(WorkPanelNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });

        s.loaded("steps", NO_STEPS)
          .loaded(
            "detail",
            detailOf(restingParent, { children: [childOf({})] })
          )
          .expect(button("Stop this thread"))
          .toBeAbsent()
          .click(button("Stop all"))
          .expect(HtmlLocator.role("group", { name: "Stop all?" }))
          .toExist()
          .click(button("Stop now"))
          .expectExact(CairnUi.RequestStop);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD, subagents: "stop" },
        });

        s.resolve(CairnUi.RequestStop, RECEIPT)
          .loaded(
            "detail",
            detailOf(
              { ...restingParent, stopRequested: true, wakeHeld: true },
              {
                children: [
                  childOf({ run: runOf("stopped"), stopRequested: true }),
                ],
              }
            )
          )
          .expect(button("Stop all"))
          .toBeAbsent()
          .expect(
            Locator.inside(
              HtmlLocator.role("list", { name: "Subagents" }),
              Locator.text("Stopped", { exact: true })
            )
          )
          .toExist();
      })
  );

  it.effect(
    "offers no stop on a resting parent whose subagents rest or are already stopping",
    () =>
      Effect.gen(function* () {
        const resting = yield* HtmlScene.make(WorkPanelNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });
        const stopping = yield* HtmlScene.make(WorkPanelNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });

        resting
          .loaded("steps", NO_STEPS)
          .loaded(
            "detail",
            detailOf(restingParent, {
              children: [childOf({ run: runOf("idle") })],
            })
          )
          .expect(button("Stop all"))
          .toBeAbsent()
          .expect(button("Stop this thread"))
          .toBeAbsent();
        stopping
          .loaded("steps", NO_STEPS)
          .loaded(
            "detail",
            detailOf(restingParent, {
              children: [childOf({ stopRequested: true })],
            })
          )
          .expect(button("Stop all"))
          .toBeAbsent()
          .expect(button("Stop this thread"))
          .toBeAbsent();
      })
  );

  it.effect(
    "names the stop Stop all on a working parent with a working subagent",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(WorkPanelNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });

        s.loaded("steps", NO_STEPS)
          .loaded(
            "detail",
            detailOf(threadRecord({ run: runOf("working") }), {
              children: [childOf({})],
            })
          )
          .expect(button("Stop all"))
          .toExist()
          .expect(button("Stop this thread"))
          .toBeAbsent();
      })
  );
});
