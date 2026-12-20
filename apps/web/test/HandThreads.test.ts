import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import type { RunState } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { openOnHand } from "@cairn/domain/RunOnHand";
import type { RunCorrection, RunOnHand } from "@cairn/domain/RunOnHand";
import {
  DisplayText,
  HAND_COMMAND_TOOL,
  HAND_EDIT_TOOL,
} from "@cairn/domain/Types";
import type {
  ProjectRow,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  callFailureText,
  describeThreadRow,
  threadStandingOf,
} from "../src/features/Describe.ts";
import { handRunLines } from "../src/features/HandStanding.ts";
import { FocusWasLost } from "../src/features/machines/MachineParts.ts";
import {
  heldForGood,
  placeOfWorkspace,
  placesOfThreads,
} from "../src/features/machines/MachinePlace.ts";
import { ProjectThreadsNoDeps } from "../src/features/shell/ProjectThreads.ts";
import { answeredSummaryOf } from "../src/features/thread/AnsweredRequest.ts";
import { appCommandsOf } from "../src/features/thread/AppCommands.ts";
import {
  ApprovalCardNoDeps,
  NOT_FOUND_WHOLE,
} from "../src/features/thread/ApprovalCard.ts";
import {
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import { footerLayoutOf } from "../src/features/thread/ComposerFooter.ts";
import { RunBannerNoDeps } from "../src/features/thread/RunBanner.ts";
import {
  handSpendText,
  ThreadDetailsNoDeps,
} from "../src/features/thread/ThreadDetails.ts";
import {
  ThreadRequestsEvents,
  ThreadRequestsNoDeps,
} from "../src/features/thread/ThreadRequests.ts";
import { runStatus } from "../src/features/thread/WorkPanel.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import {
  approvalLine,
  approvalOf,
  AT,
  BRAIN_A,
  brainSettings,
  detailOf,
  handLine,
  MAC,
  MAC_FOLDER,
  machinesView,
  ON_MAC,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";
import { focusTarget } from "./FocusTarget.ts";

const CHILD = ThreadId.make("thread-seedlings");

const MACHINES = machinesView({
  hands: [handLine()],
  threads: [
    {
      threadId: CHILD,
      hand: MAC,
      working: false,
      leftovers: [],
      deleted: false,
    },
  ],
});

const PLACE = Option.getOrThrow(placeOfWorkspace(MACHINES.state, ON_MAC));

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const slot = (name: string) => Locator.attr("data-slot", name);

const runOf = (fields: Partial<RunState>): RunState => ({
  activity: "idle",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
  ...fields,
});

const onHandOf = (fields: Partial<RunOnHand> = {}): RunOnHand => ({
  ...openOnHand(MAC),
  ...fields,
});

const lostLink = (asked = true) =>
  Option.some({
    since: AT,
    detail: DisplayText.make("ssh: connect timed out"),
    asked,
  });

const correctedFrom = (
  ending: "unknown" | "never_started"
): Option.Option<RunCorrection> =>
  Option.some({
    at: AT,
    was: {
      outcome: "failed",
      errorClass: Option.some("unknown"),
      errorDetail: Option.none(),
      ending,
      recordedAt: Option.some(AT),
    },
  });

const live = (fields: Partial<RunOnHand>) =>
  runOf({ activity: "working", onHand: onHandOf(fields) });

const LOST = runOf({
  activity: "failed",
  onHand: onHandOf({ ending: Option.some("unknown") }),
  errorClass: Option.some("unknown"),
  errorDetail: Option.some(
    DisplayText.make(
      "Outcome unknown. mac has no record of it. Look at the folder before you send it again."
    )
  ),
});

const UNSTARTED = runOf({
  activity: "failed",
  onHand: onHandOf({ ending: Option.some("never_started") }),
  errorClass: Option.some("transport_error"),
  errorDetail: Option.some(
    DisplayText.make(
      "Cairn could not reach mac, so nothing was started there. ssh: connect timed out"
    )
  ),
});

const onMac = (run: RunState, stopRequested = false) =>
  threadRecord({
    workspace: ON_MAC,
    run,
    stopRequested,
    spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  });

const wordOf = (run: RunState, stopRequested = false) =>
  runStatus(CHILD, onMac(run, stopRequested)).word;

describe("the outcome of a run on a hand", () => {
  it("tells an unknown outcome, a run that never started and an unconfirmed stop apart", () => {
    assert.strictEqual(wordOf(LOST), "Outcome unknown");
    assert.strictEqual(wordOf(UNSTARTED), "Not started");
    assert.strictEqual(
      wordOf(
        runOf({ activity: "working", onHand: onHandOf({ stop: "requested" }) })
      ),
      "Stopping"
    );
    assert.notStrictEqual(wordOf(runOf({})), "Stopping");
  });

  it("says Stopping for a run kept before hands recorded one", () => {
    assert.strictEqual(
      wordOf(runOf({ activity: "working" }), true),
      "Stopping"
    );
    assert.notStrictEqual(wordOf(runOf({ activity: "working" })), "Stopping");
  });

  it("says a lost connection, alone and while stopping", () => {
    assert.strictEqual(
      wordOf(live({ linkLost: lostLink() })),
      "Connection lost"
    );
    assert.strictEqual(
      wordOf(live({ linkLost: lostLink(), stop: "requested" })),
      "Stopping, connection lost"
    );
    assert.match(
      handRunLines(live({ linkLost: lostLink() }), "Mac").join(" "),
      /Work may be continuing on Mac; Cairn keeps trying\./u
    );
    assert.match(
      handRunLines(live({ linkLost: lostLink(false) }), "Mac").join(" "),
      /Nothing has started there yet/u
    );
  });

  it("reads a run settled before hands kept a record by its error class", () => {
    const before = runOf({
      activity: "failed",
      errorClass: Option.some("unknown"),
    });

    assert.strictEqual(wordOf(before), "Outcome unknown");
    assert.strictEqual(
      runStatus(CHILD, threadRecord({ run: before })).word,
      "Failed"
    );
  });

  it.effect(
    "shows the real outcome of a corrected run and says it plainly",
    () =>
      Effect.gen(function* () {
        const corrected = onMac(
          runOf({
            onHand: onHandOf({
              ending: Option.some("confirmed"),
              correction: correctedFrom("unknown"),
            }),
          })
        );
        const s = yield* HtmlScene.make(RunBannerNoDeps, {
          brainId: BRAIN_A,
          threadId: CHILD,
          place: PLACE,
        });

        assert.deepStrictEqual(
          threadStandingOf(CHILD, corrected),
          Option.none()
        );
        s.loaded("detail", detailOf(corrected))
          .expect(slot("hand-notice"))
          .toHaveText(
            /^(?!.*may be continuing).*First recorded as outcome unknown; Potting shed Mac answered at .*\. Nothing was run again\./u
          )
          .click(button("Dismiss"))
          .expect(slot("hand-notice"))
          .toBeAbsent();
      })
  );

  it.effect("keeps a correction of a failed run outside the fold", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        place: PLACE,
      });

      s.loaded(
        "detail",
        detailOf(
          onMac(
            runOf({
              activity: "failed",
              errorClass: Option.some("provider_error"),
              errorDetail: Option.some(DisplayText.make("Codex gave up.")),
              onHand: onHandOf({
                ending: Option.some("confirmed"),
                correction: correctedFrom("never_started"),
              }),
            })
          )
        )
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/Codex gave up\..*First recorded as not started;/u);
    })
  );

  it.effect("says when a settled run's end is not confirmed there", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: CHILD,
        place: PLACE,
      });

      s.loaded(
        "detail",
        detailOf(
          onMac(
            runOf({
              activity: "stopped",
              onHand: onHandOf({
                ending: Option.some("confirmed"),
                leftover: true,
              }),
            })
          )
        )
      )
        .expect(slot("hand-notice"))
        .toHaveText(/Potting shed Mac has not confirmed this run ended\./u);
    })
  );

  it.effect("says a stopped run was corrected, not that it stopped twice", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: CHILD,
        place: PLACE,
      });

      s.loaded(
        "detail",
        detailOf(
          onMac(
            runOf({
              activity: "stopped",
              onHand: onHandOf({
                ending: Option.some("confirmed"),
                correction: correctedFrom("unknown"),
              }),
            })
          )
        )
      )
        .expect(slot("hand-notice"))
        .toHaveText(/Outcome corrected\..*First recorded as outcome unknown/u);
    })
  );

  it("keeps a plain failure and a brain's own thread as they were", () => {
    assert.deepStrictEqual(
      threadStandingOf(
        CHILD,
        onMac(
          runOf({
            activity: "failed",
            errorClass: Option.some("transport_error"),
            errorDetail: Option.some(DisplayText.make("The link dropped.")),
          })
        )
      ),
      Option.none()
    );
    assert.deepStrictEqual(
      threadStandingOf(
        CHILD,
        threadRecord({
          run: runOf({ activity: "working" }),
          stopRequested: true,
        })
      ),
      Option.none()
    );
  });

  it.effect("says in the banner that nothing was started", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        place: PLACE,
      });

      s.loaded("detail", detailOf(onMac(UNSTARTED)))
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/Not started\..*nothing was started there\./u);
    })
  );

  it.effect("says a folder in use kept the run from starting", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        place: PLACE,
      });

      s.loaded(
        "detail",
        detailOf(
          onMac({
            ...UNSTARTED,
            errorDetail: Option.some(
              DisplayText.make(
                "Another run, of thread thread-garden, is still working in /Users/me/beds. Nothing was run."
              )
            ),
          })
        )
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          /Not started\..*Another run, of thread thread-garden, is still working/u
        );
    })
  );

  it.effect("folds the rest of a lost run's facts behind More", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RunBannerNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        place: PLACE,
      });

      s.loaded("detail", detailOf(onMac(LOST)))
        .expect(HtmlLocator.role("status"))
        .toHaveText(/^(?!.*Look at the folder)/u)
        .click(button("More about this run"))
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Look at the folder before you send it again/u)
        .expect(button("Less about this run"))
        .toExist();
    })
  );
});

const target = (working: boolean, stopRequested = false) =>
  ComposerTarget.Thread({
    threadId: THREAD,
    model: Option.none(),
    permissions: { mode: "approval-required", allow: [] },
    modes: ["approval-required"],
    working,
    stopRequested,
  });

const composerAt = (working: boolean, stopRequested = false, place = PLACE) =>
  Effect.map(
    HtmlScene.make(ComposerNoDeps, {
      brainId: BRAIN_A,
      target: target(working, stopRequested),
      sendShortcut: "enter",
      followUp: "queue",
      workspaceLabel: "Potting shed Mac",
      place,
      placeholder: "Write to this thread",
      history: [],
    }),
    (s) => s.loaded("settings", viewOf(brainSettings()))
  );

describe("the composer of a thread on a hand", () => {
  it.effect("holds a message while a run works and says why", () =>
    Effect.gen(function* () {
      const s = yield* composerAt(true);

      s.expect(slot("hand-holds"))
        .toHaveText(
          "Runs on Potting shed Mac; it takes the next message when this run ends."
        )
        .expect(button(/Steer/u))
        .toBeAbsent()
        .expect(button(/Queue/u))
        .toBeAbsent()
        .expect(button(/Stop/u))
        .toExist()
        .type(HtmlLocator.role("textbox"), "and the south bed")
        .fire(HtmlLocator.role("textbox"), "keydown", {
          key: "Enter",
          code: "Enter",
          shift: false,
          ctrl: false,
          meta: false,
          alt: false,
          repeat: false,
          composing: false,
        });

      assert.deepStrictEqual(
        s.pending.filter(({ command }) => command.name.includes("Send")),
        []
      );
    })
  );

  it.effect("waits for the machine to confirm a stop", () =>
    Effect.gen(function* () {
      const s = yield* composerAt(true, true);

      s.expect(slot("hand-holds")).toHaveText(
        "Stopping; waiting for Potting shed Mac to confirm."
      );
    })
  );

  it.effect("says nothing between runs", () =>
    Effect.gen(function* () {
      const s = yield* composerAt(false);

      s.expect(slot("hand-holds")).toBeAbsent();
    })
  );

  it.effect("holds every message once the machine is removed", () =>
    Effect.gen(function* () {
      const s = yield* composerAt(false, false, {
        ...PLACE,
        standing: "removed",
      });

      s.type(HtmlLocator.role("textbox"), "and the south bed")
        .expect(slot("hand-holds"))
        .toHaveText(
          "Potting shed Mac was removed from Cairn, so nothing can be sent to this thread. To go on here, add it again under the same name in Settings, under Machines."
        )
        .expect(button("Send"))
        .toHaveAttribute("aria-disabled", "true");
    })
  );

  it("says the same when the brain refuses a message to a removed machine", () => {
    const said = callFailureText(
      new BrainRequestFailed({
        operation: "submitTurn",
        reason: "refused",
        status: Option.some(409),
        code: Option.some("hand_removed"),
        detail: Option.some("The hand mac is removed."),
      })
    );

    assert.match(said, /add it again under the same name in Settings/u);
    assert.include(
      heldForGood({ ...PLACE, standing: "removed" }),
      "add it again under the same name in Settings"
    );
  });

  it("never folds the machine away, and offers no model to choose", () => {
    const layout = footerLayoutOf({
      width: Option.some(300),
      showsFollowUps: false,
      showsStash: false,
      onHand: true,
    });

    assert.deepStrictEqual(layout, { folded: ["mode"], narrow: true });
    assert.notInclude(
      appCommandsOf({
        inThread: true,
        picksModel: false,
        working: false,
        refreshable: true,
      }).map(({ name }) => name),
      "model"
    );
  });
});

const handAsk = (
  id: string,
  toolName: string,
  summary: string,
  fields: Partial<RequestedApproval> = {}
) =>
  approvalLine(
    id,
    approvalOf({ _tag: "tool_gate", toolName, summary }, fields)
  );

const CUT_SUMMARY =
  "printf 'beds'\n[Cut here. Read all of it in the thread before you accept.]\n\nOn mac, in /Users/me/beds.\nThe agent's reason: it needs the bed list.";

const settled = (toolName: string, summary: string) => {
  const { kind, subject } = answeredSummaryOf(
    handAsk("approval-settled", toolName, summary, { threadId: CHILD }).approval
  );

  return { kind, subject };
};

const called = (commands: string | ReadonlyArray<string>, truncated = false) =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: CHILD }), {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: 1,
      items: [
        {
          offset: 0,
          entryId: 1,
          kind: "message",
          role: "assistant",
          from: null,
          content: [
            {
              role: "assistant",
              content: [commands].flat().map((command, index) => ({
                type: "toolCall",
                id: `call-${String(index)}`,
                name: HAND_COMMAND_TOOL,
                arguments: { command, cwd: "/Users/me/beds" },
              })),
            },
          ],
          data: null,
          truncated,
        },
      ],
    },
  });

const cardOf = (summary: string, pinsActions = false) => {
  const { approval, approvalId } = handAsk(
    "approval-cut",
    HAND_COMMAND_TOOL,
    summary,
    { threadId: CHILD }
  );

  return Effect.map(
    HtmlScene.make(ApprovalCardNoDeps, {
      brainId: BRAIN_A,
      threadId: CHILD,
      approvalId,
      approval,
      pinsActions,
    }),
    (s) => s.loaded("machines", MACHINES)
  );
};

const ALL_OF_IT = Locator.text("This is all of it.");

describe("an approval from a hand", () => {
  const cutCard = cardOf(CUT_SUMMARY);

  it.effect("never says all of a command that is cut everywhere is shown", () =>
    Effect.gen(function* () {
      const s = yield* cardOf(
        "Too long to show whole, here or in the thread.\nprintf 'beds'\n[Cut here.]\n\nOn mac, in /Users/me/beds."
      );
      const warning = slot("gated-unreadable");

      s.expect(warning)
        .toHaveText(/too long for Cairn to show in full.*cannot read in full/u)
        .expect(button("Read all of it"))
        .toBeAbsent()
        .click(button("Show more of it"))
        .loaded("transcript", called("printf 'beds' && make some"))
        .expect(slot("gated-work"))
        .toHaveText("printf 'beds' && make some")
        .expect(slot("gated-cut"))
        .toHaveText(/more of it, but not all/u)
        .expect(ALL_OF_IT)
        .toBeAbsent()
        .expect(warning)
        .toExist();
    })
  );

  it.effect("never offers more of a cut command than it already shows", () =>
    Effect.gen(function* () {
      const s = yield* cardOf(
        "Too long to show whole, here or in the thread.\nprintf 'beds'\n[Cut here.]\n\nOn mac, in /Users/me/beds."
      );

      s.click(button("Show more of it"))
        .loaded("transcript", called("printf 'beds'"))
        .expect(slot("gated-cut"))
        .toHaveText(/^The thread holds no more of it\./u)
        .expect(slot("gated-unreadable"))
        .toExist();
    })
  );

  it.effect("says all is shown only for one call the thread holds whole", () =>
    Effect.gen(function* () {
      const held = "printf 'beds' && make everything";

      for (const { state, all } of [
        { state: called(held), all: 1 },
        { state: called(held, true), all: 0 },
        { state: called([held, "printf 'beds' && rm -r beds"]), all: 0 },
      ]) {
        const s = yield* cutCard;

        s.click(button("Read all of it"))
          .loaded("transcript", state)
          .expect(ALL_OF_IT)
          .toHaveCount(all);
      }
    })
  );

  it.effect("keeps the decision outside everything that scrolls", () =>
    Effect.gen(function* () {
      const s = yield* cardOf(CUT_SUMMARY, true);

      s.expect(button("Allow once"))
        .toExist()
        .expect(
          Locator.inside(
            Locator.className("overflow-y-auto"),
            slot("gated-work")
          )
        )
        .toExist()
        .expect(
          Locator.inside(
            Locator.className("overflow-y-auto"),
            button("Allow once")
          )
        )
        .toBeAbsent()
        .expect(Locator.className("sticky"))
        .toBeAbsent();
    })
  );

  it.effect("goes to the next request, then to the composer", () =>
    Effect.gen(function* () {
      const asks = ["approval-1", "approval-2"].map((id) =>
        handAsk(
          id,
          HAND_COMMAND_TOOL,
          "make beds\n\nOn mac, in /Users/me/beds.",
          {
            threadId: CHILD,
            parentThreadId: Option.some(THREAD),
            rootThreadId: THREAD,
          }
        )
      );
      const waiting = (descendantRequests: typeof asks) =>
        detailOf(threadRecord(), {
          children: [{ threadId: CHILD, thread: onMac(runOf({})) }],
          descendantRequests,
        });
      const request = slot("descendant-request");
      const entered = { within: false };
      const s = yield* HtmlScene.make(ThreadRequestsNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("detail", waiting(asks))
        .loaded("machines", MACHINES)
        .fire(request, "focusin", entered)
        .loaded("detail", waiting(asks.slice(1)))
        .mounted(FocusWasLost(), true);
      assert.strictEqual(focusTarget(s), "From Garden planner");
      s.resolve(HtmlCommand.Focus, { found: true })
        .fire(request, "focusin", entered)
        .loaded("detail", waiting([]))
        .mounted(FocusWasLost(), true)
        .emitted(ThreadRequestsEvents.SettledLast());
    })
  );

  it.effect("opens the whole of a cut command in the card", () =>
    Effect.gen(function* () {
      const s = yield* cutCard;

      s.expect(slot("gated-reason"))
        .toHaveText(/it needs the bed list\./u)
        .click(button("Read all of it"))
        .loaded("transcript", called("printf 'beds' && make everything"))
        .expect(slot("gated-work"))
        .toHaveText("printf 'beds' && make everything")
        .click(button("Show the start"))
        .expect(slot("gated-work"))
        .toHaveText("printf 'beds'");
    })
  );

  it("leaves a short record of what was asked once it is settled", () => {
    assert.deepStrictEqual(settled(HAND_COMMAND_TOOL, CUT_SUMMARY), {
      kind: "Command",
      subject: "printf 'beds'",
    });
    assert.deepStrictEqual(
      settled(
        HAND_EDIT_TOOL,
        "Changes 1 file\n\nupdate a.txt\n+one\n\nOn mac, in /Users/me/beds."
      ),
      { kind: "File changes", subject: "Changes 1 file" }
    );
  });

  it.effect("says so when the thread holds no such command", () =>
    Effect.gen(function* () {
      const s = yield* cutCard;

      s.click(button("Read all of it"))
        .loaded("transcript", called("something else"))
        .expect(Locator.text(NOT_FOUND_WHOLE))
        .toExist();
    })
  );

  it.effect("keeps four asks in reach, one open and three as rows", () =>
    Effect.gen(function* () {
      const asks = [1, 2, 3, 4].map((n) =>
        handAsk(
          `approval-${String(n)}`,
          n === 4 ? HAND_EDIT_TOOL : HAND_COMMAND_TOOL,
          n === 4
            ? "Changes 1 file\n\nupdate a.txt\n+one\n\nOn mac, in /Users/me/beds."
            : `make bed-${String(n)}\n\nOn mac, in /Users/me/beds.`,
          {
            threadId: CHILD,
            parentThreadId: Option.some(THREAD),
            rootThreadId: THREAD,
          }
        )
      );
      const s = yield* HtmlScene.make(ThreadRequestsNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded(
        "detail",
        detailOf(threadRecord(), {
          children: [{ threadId: CHILD, thread: onMac(runOf({})) }],
          descendantRequests: asks,
        })
      )
        .loaded("machines", MACHINES)
        .expect(slot("waiting-ask"))
        .toHaveCount(3)
        .click(button(/^Potting shed Mac wants to change files/u))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(slot("waiting-ask"))
        .toHaveCount(3)
        .expect(button(/^Potting shed Mac wants to change files/u))
        .toBeAbsent();
    })
  );
});

describe("where a thread on a hand runs", () => {
  it.effect("is one block in the details, with no price", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadDetailsNoDeps, {
        brainId: BRAIN_A,
        threadId: CHILD,
        root: Option.none(),
      });

      s.loaded("detail", detailOf(onMac(runOf({}))))
        .loaded("machines", MACHINES)
        .loaded(
          "transcript",
          emptyTranscript({ brainId: BRAIN_A, threadId: CHILD })
        )
        .expect(HtmlLocator.role("region", { name: "Runs on" }))
        .toHaveText(
          /Potting shed Mac.*mac.*shed\.invalid.*\/Users\/me\/beds.*separate checkout/u
        )
        .expect(slot("details-spend"))
        .toBeAbsent()
        .expect(Locator.text(handSpendText(PLACE)))
        .toExist();
    })
  );

  it("names the folder on the hover card only when it is known", () => {
    const known = MACHINES.state.pipe(
      Option.map((machines) => ({
        ...machines,
        threads: machines.threads.map((thread) => ({
          ...thread,
          folder: MAC_FOLDER,
        })),
      }))
    );

    assert.deepStrictEqual(
      placesOfThreads(known).get(CHILD)?.folder,
      Option.some(MAC_FOLDER)
    );
    assert.deepStrictEqual(
      placesOfThreads(MACHINES.state).get(CHILD)?.folder,
      Option.none()
    );
  });

  it.effect("is named on the subagent's sidebar row", () =>
    Effect.gen(function* () {
      const child: ThreadRow = {
        threadId: CHILD,
        title: Option.some("Seedlings"),
        model: Option.none(),
        relation: Option.some("subagent"),
        run: LOST,
        lastActivityAt: AT,
        branch: Option.none(),
        spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
        resting: false,
        pendingRequests: 0,
        requestKinds: [],
        liveChildren: 0,
        unseen: false,
        goal: Option.none(),
      };
      const row: ProjectRow = {
        projectId: ProjectId.make("project-garden"),
        title: "Garden",
        isScratch: false,
        projectThread: Option.none(),
        managed: [child],
        topLevel: [],
        liveCount: 0,
        restingCount: 0,
        earlierCount: 0,
        pendingRequests: 0,
        needsYou: false,
      };
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
        brainId: BRAIN_A,
        row,
        activeThreadId: Option.none(),
      });

      s.loaded("machines", MACHINES)
        .expect(Locator.attr("data-thread", CHILD))
        .toHaveText(/^SeedlingsPotting shed MacUnknown$/u)
        .expect(slot("row-subtitle"))
        .toHaveAttribute("title", "Subagent · on Potting shed Mac")
        .expect(slot("row-meta"))
        .toHaveAttribute("class", /^(?!.*\bflex-wrap\b)/u)
        .expect(slot("row-state"))
        .toHaveAttribute("title", "Outcome unknown");

      assert.strictEqual(describeThreadRow(child).word, "Outcome unknown");
      assert.deepStrictEqual(
        describeThreadRow(
          { ...child, run: runOf({ activity: "stopped" }), unseen: true },
          true
        ),
        { word: "Stopped", tone: "neutral" }
      );
    })
  );
});
