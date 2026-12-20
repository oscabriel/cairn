import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { AccountId, RunId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { ModelSpec, NO_LIMIT_BUDGET } from "@cairn/domain/Types";
import type { RunFailureClass } from "@cairn/domain/Types";
import type { UsagePage } from "@cairn/domain/views/UsagePageView";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { RunBannerNoDeps } from "../src/features/thread/RunBanner.ts";
import { isCatchingUp, SubmitTurn } from "../src/queries/BrainCommands.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { MintId } from "../src/queries/ClientCommands.ts";
import { BRAIN_A, detailOf, THREAD, threadRecord, viewOf } from "./Fixtures.ts";

const FIRST_RUN = RunId.make("run-first");

const NEXT_RUN = RunId.make("run-next");

const PROVIDER_WORDS = "invalid_request_error: the model turned this away";

const PLAN_MODEL = ModelSpec.make("anthropic/claude-plan-1");

const RESETS_AT = DateTime.makeUnsafe("2026-12-11T17:45:00Z");

const LATER_ELSEWHERE = DateTime.makeUnsafe("2026-12-14T08:00:00Z");

const banner = Locator.attr("data-slot", "banner");

const alert = HtmlLocator.role("alert");

const continueButton = HtmlLocator.role("button", { name: "Continue" });

const dismissButton = HtmlLocator.role("button", { name: "Dismiss" });

const continueRefusal = Locator.attr("data-slot", "run-banner-error");

const failedThread = (
  runId: RunId,
  failure: RunFailureClass,
  detail: Option.Option<string>,
  model: Option.Option<ModelSpec> = Option.none()
): ThreadRecord =>
  threadRecord({
    model,
    run: {
      activity: "failed",
      runId: Option.some(runId),
      errorClass: Option.some(failure),
      errorDetail: detail,
      startedAt: Option.none(),
      endedAt: Option.none(),
    },
  });

const planWindow = (resetsAt: DateTime.Utc, exhausted: boolean) => ({
  id: exhausted ? "five-hour" : "weekly",
  label: exhausted ? "Five hours" : "This week",
  used: Option.some(exhausted ? 1 : 0.3),
  resetsAt: Option.some(resetsAt),
  exhausted,
});

const usagePage: UsagePage = {
  ledger: [],
  threads: [],
  workflows: [],
  providers: [
    {
      accountId: AccountId.make("account-plan"),
      provider: "anthropic",
      label: "Plan account",
      connected: true,
      usageReading: "read",
      planWindows: [
        planWindow(RESETS_AT, true),
        planWindow(LATER_ELSEWHERE, false),
      ],
    },
    {
      accountId: AccountId.make("account-go"),
      provider: "opencode-go",
      label: "OpenCode Go",
      connected: true,
      usageReading: "read",
      planWindows: [planWindow(LATER_ELSEWHERE, true)],
    },
  ],
  defaultBudget: NO_LIMIT_BUDGET,
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const localResetWords = (at: DateTime.Utc): string => {
  const local = DateTime.toParts(
    DateTime.makeZonedUnsafe(DateTime.toEpochMillis(at), {
      timeZone: DateTime.zoneMakeLocal(),
    })
  );
  const clock = [local.hour, local.minute]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");

  return `${clock} on ${MONTHS[local.month - 1] ?? "?"} ${String(local.day)}`;
};

const refusedWith = (code: string) =>
  new BrainRequestFailed({
    operation: "submitTurn",
    reason: "refused",
    status: Option.some(409),
    code: Option.some(code),
    detail: Option.none(),
  });

const openBanner = HtmlScene.make(RunBannerNoDeps, {
  brainId: BRAIN_A,
  threadId: THREAD,
});

describe("the failed run banner", () => {
  it.effect("shows the provider's own words beside the class sentence", () =>
    Effect.gen(function* () {
      const s = yield* openBanner;

      s.loaded(
        "detail",
        detailOf(
          failedThread(FIRST_RUN, "provider_error", Option.some(PROVIDER_WORDS))
        )
      )
        .expect(alert)
        .toHaveText(
          `This thread's last run failed. The model provider refused the request. Check that the thread's model is still offered and that its provider is healthy. The provider said: ${PROVIDER_WORDS}.`
        );
    })
  );

  it.effect(
    "names when an exhausted plan window of the thread's provider resets",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded(
          "detail",
          detailOf(
            failedThread(
              FIRST_RUN,
              "usage_limit",
              Option.some("usage limit reached for this plan"),
              Option.some(PLAN_MODEL)
            )
          )
        )
          .expect(alert)
          .toHaveText(
            "This thread's last run failed. The provider's usage limit is spent. Try again when it resets. The provider said: usage limit reached for this plan."
          )
          .loaded("usage", viewOf(usagePage))
          .expect(alert)
          .toHaveText(
            `This thread's last run failed. Usage limit reached. Retry after ${localResetWords(RESETS_AT)}. The provider said: usage limit reached for this plan.`
          );
      })
  );

  it.effect("stays dismissed until a later run fails", () =>
    Effect.gen(function* () {
      const s = yield* openBanner;

      s.loaded(
        "detail",
        detailOf(failedThread(FIRST_RUN, "provider_error", Option.none()))
      )
        .expect(banner)
        .toExist()
        .click(dismissButton)
        .expect(banner)
        .toBeAbsent()
        .loaded(
          "detail",
          detailOf(
            failedThread(
              FIRST_RUN,
              "provider_error",
              Option.some(PROVIDER_WORDS)
            )
          )
        )
        .expect(banner)
        .toBeAbsent()
        .loaded(
          "detail",
          detailOf(failedThread(NEXT_RUN, "transport_error", Option.none()))
        )
        .expect(alert)
        .toHaveText(
          "This thread's last run failed. The model provider could not be reached. Check the brain's network and try again."
        );
    })
  );

  it.effect(
    "continues the failed turn with an empty continue message and says when the brain refuses",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded(
          "detail",
          detailOf(failedThread(FIRST_RUN, "provider_error", Option.none()))
        )
          .click(continueButton)
          .expectExact(MintId)
          .resolve(MintId, "msg-continue")
          .expectExact(SubmitTurn);

        const sent = s.pending[0]?.command.args;

        s.expect(continueButton)
          .toHaveAttributes({ "aria-busy": "true" })
          .fail(
            SubmitTurn,
            new BrainRequestFailed({
              operation: "submitTurn",
              reason: "refused",
              status: Option.some(409),
              code: Option.some("thread_busy"),
              detail: Option.some(
                "This thread is working, so there is nothing to continue. Wait for its run to end, then continue."
              ),
            })
          )
          .expect(continueRefusal)
          .toHaveText(
            "The brain refused the request (refused: thread_busy). This thread is working, so there is nothing to continue. Wait for its run to end, then continue."
          )
          .click(continueButton)
          .expectExact(MintId)
          .resolve(MintId, "msg-again")
          .expectExact(SubmitTurn)
          .resolve(SubmitTurn, {
            accepted: true,
            requestId: RequestId.make("msg-again"),
          })
          .expect(continueButton)
          .toHaveAttributes({ "aria-busy": "true" });

        assert.deepStrictEqual(sent, {
          brainId: BRAIN_A,
          threadId: THREAD,
          text: "",
          requestId: "msg-continue",
          continue: true,
        });
      })
  );

  it.effect(
    "offers no Continue on an archived thread but keeps its words and Dismiss",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded(
          "detail",
          detailOf({
            ...failedThread(
              FIRST_RUN,
              "provider_error",
              Option.some(PROVIDER_WORDS)
            ),
            archived: true,
          })
        )
          .expect(alert)
          .toHaveText(
            `This thread's last run failed. The model provider refused the request. Check that the thread's model is still offered and that its provider is healthy. The provider said: ${PROVIDER_WORDS}.`
          )
          .expect(continueButton)
          .toBeAbsent()
          .click(dismissButton)
          .expect(banner)
          .toBeAbsent();
      })
  );

  it.effect(
    "drops a refused Continue's reason once a later run is the failed one",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded(
          "detail",
          detailOf(failedThread(FIRST_RUN, "provider_error", Option.none()))
        )
          .click(continueButton)
          .expectExact(MintId)
          .resolve(MintId, "msg-continue")
          .expectExact(SubmitTurn)
          .fail(SubmitTurn, refusedWith("thread_busy"))
          .expect(continueRefusal)
          .toExist()
          .loaded(
            "detail",
            detailOf(
              threadRecord({
                run: {
                  activity: "working",
                  runId: Option.some(NEXT_RUN),
                  errorClass: Option.none(),
                  errorDetail: Option.none(),
                  startedAt: Option.none(),
                  endedAt: Option.none(),
                },
              })
            )
          )
          .loaded(
            "detail",
            detailOf(failedThread(NEXT_RUN, "transport_error", Option.none()))
          )
          .expect(banner)
          .toExist()
          .expect(continueRefusal)
          .toBeAbsent();
      })
  );
});

describe("a refusal to continue", () => {
  it("is retried only while the brain may still be opening the thread", () => {
    assert.deepStrictEqual(
      [
        "attachment_unavailable",
        "hand_removed",
        "launch_failed",
        "no_model_configured",
        "nothing_to_continue",
        "on_a_hand",
        "read_only",
        "thread_archived",
        "thread_busy",
        "not_found",
        "thread_not_open",
      ].filter((code) => isCatchingUp(refusedWith(code))),
      ["not_found", "thread_not_open"]
    );
  });
});
