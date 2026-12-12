import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { NotUsageLimited } from "@cairn/domain/aggregates/Thread";
import { RunId } from "@cairn/domain/Ids";
import type { RunFailureClass } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { NOT_USAGE_LIMITED_TEXT } from "../src/features/Describe.ts";
import { RunBannerNoDeps } from "../src/features/thread/RunBanner.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  AT,
  BRAIN_A,
  detailOf,
  RECEIPT,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const LIMITED_RUN = RunId.make("run-limited");

const RESUMES_AT = DateTime.makeUnsafe("2026-12-11T18:46:00Z");

const PROVIDER_WORDS = "usage limit reached for this plan";

const alert = HtmlLocator.role("alert");

const resumeAtReset = HtmlLocator.role("button", { name: "Resume at reset" });

const cancelResume = HtmlLocator.role("button", {
  name: "Cancel auto-resume",
});

const refusal = Locator.attr("data-slot", "run-banner-error");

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

const localClockWords = (at: DateTime.Utc): string => {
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

const failedOn = (
  failure: RunFailureClass,
  fields: Partial<ThreadRecord> = {}
): ThreadRecord =>
  threadRecord({
    run: {
      activity: "failed",
      runId: Option.some(LIMITED_RUN),
      errorClass: Option.some(failure),
      errorDetail: Option.some(PROVIDER_WORDS),
      startedAt: Option.none(),
      endedAt: Option.some(AT),
    },
    ...fields,
  });

const armed = failedOn("usage_limit", {
  limitResume: Option.some({ runId: LIMITED_RUN, at: RESUMES_AT }),
});

const openBanner = HtmlScene.make(RunBannerNoDeps, {
  brainId: BRAIN_A,
  threadId: THREAD,
});

describe("the run banner on a usage-limited thread", () => {
  it.effect(
    "offers to resume at the reset, then says when it resumes and offers to cancel, sending each command for the thread",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded("detail", detailOf(failedOn("usage_limit")))
          .keepPending("usage")
          .expect(cancelResume)
          .toBeAbsent()
          .click(resumeAtReset)
          .expectExact(CairnUi.ArmLimitResume);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD },
        });

        s.expect(resumeAtReset)
          .toHaveAttributes({ "aria-busy": "true" })
          .resolve(CairnUi.ArmLimitResume, RECEIPT)
          .loaded("detail", detailOf(armed))
          .expect(alert)
          .toHaveText(
            `This thread's last run failed. Usage limit reached. Resumes at ${localClockWords(RESUMES_AT)}. The provider said: ${PROVIDER_WORDS}.`
          )
          .expect(resumeAtReset)
          .toBeAbsent()
          .click(cancelResume)
          .expectExact(CairnUi.DisarmLimitResume);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD },
        });

        s.resolve(CairnUi.DisarmLimitResume, RECEIPT)
          .loaded("detail", detailOf(failedOn("usage_limit")))
          .expect(resumeAtReset)
          .toExist()
          .expect(cancelResume)
          .toBeAbsent();
      })
  );

  it.effect(
    "says why the brain refused to arm the resume, and lets the user ask again",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded("detail", detailOf(failedOn("usage_limit")))
          .keepPending("usage")
          .click(resumeAtReset)
          .expectExact(CairnUi.ArmLimitResume)
          .fail(CairnUi.ArmLimitResume, {
            _tag: "Rejected",
            commandId: "command-1",
            rejection: new NotUsageLimited({ threadId: THREAD }),
          })
          .expect(refusal)
          .toHaveText(NOT_USAGE_LIMITED_TEXT)
          .click(resumeAtReset)
          .expectExact(CairnUi.ArmLimitResume)
          .expect(refusal)
          .toBeAbsent()
          .resolve(CairnUi.ArmLimitResume, RECEIPT);
      })
  );

  it.effect(
    "offers no resume for another failure or on an archived thread",
    () =>
      Effect.gen(function* () {
        const s = yield* openBanner;

        s.loaded("detail", detailOf(failedOn("provider_error")))
          .expect(alert)
          .toExist()
          .expect(resumeAtReset)
          .toBeAbsent()
          .loaded(
            "detail",
            detailOf(failedOn("usage_limit", { archived: true }))
          )
          .keepPending("usage")
          .expect(alert)
          .toExist()
          .expect(resumeAtReset)
          .toBeAbsent()
          .expect(cancelResume)
          .toBeAbsent();
      })
  );
});
