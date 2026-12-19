import {
  armedFor,
  canRetryLaunch,
  couldNotStart,
  limitedRunOf,
} from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BRAIN_KEY, BrainId, RunId, ThreadId } from "@cairn/domain/Ids";
import { exhaustedWindowReset } from "@cairn/domain/policies/ResumeLimitedRuns";
import { RequestId } from "@cairn/domain/Ports";
import type { RunFailureClass } from "@cairn/domain/Types";
import type { UsagePage } from "@cairn/domain/views/UsagePageView";
import type { DateTime } from "effect";
import { Equal, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Banner } from "../../kit/Banner.ts";
import { Button, buttonDefaults, IconButton } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { SubmitTurn } from "../../queries/BrainCommands.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import {
  callFailureText,
  commandFailureText,
  launchFailureText,
  providerWordsText,
  runFailureText,
  usageLimitResetText,
  usageLimitResumeText,
} from "../Describe.ts";
import type { CommandFailure } from "../Describe.ts";
import { threadOf } from "./ThreadDetailResult.ts";
import { LOCAL_ZONE } from "./TimeFormat.ts";

const FailureKey = Schema.Struct({
  runId: Schema.Option(RunId),
  endedAt: Schema.Option(Schema.DateTimeUtc),
});

type FailureKey = typeof FailureKey.Type;

export const RunBannerMessage = UiSchema.TaggedEnum({
  ClickedContinue: { failureKey: FailureKey },
  MintedContinue: { failureKey: FailureKey, requestId: Schema.String },
  ContinueAccepted: {},
  ContinueFailed: { failureKey: FailureKey, reason: Schema.String },
  ClickedDismiss: { failureKey: FailureKey },
  ClickedTryAgain: { failureKey: FailureKey },
  TryAgainAccepted: {},
  TryAgainFailed: { failureKey: FailureKey, reason: Schema.String },
  ClickedLimitResume: { failureKey: FailureKey, arm: Schema.Boolean },
  LimitResumeChanged: {},
  LimitResumeFailed: { failureKey: FailureKey, reason: Schema.String },
});

export type RunBannerMessage = typeof RunBannerMessage.Type;

export const RunBannerProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export const RunBannerModel = Schema.Struct({
  dismissed: Schema.Option(FailureKey),
  continuing: Schema.Option(FailureKey),
  retrying: Schema.Option(FailureKey),
  changingResume: Schema.Option(FailureKey),
  refusal: Schema.Option(
    Schema.Struct({ failureKey: FailureKey, reason: Schema.String })
  ),
});

export type RunBannerModel = typeof RunBannerModel.Type;

interface FailedRun {
  readonly failureKey: FailureKey;
  readonly failure: RunFailureClass;
  readonly providerWords: Option.Option<string>;
  readonly model: ThreadRecord["model"];
  readonly archived: boolean;
  readonly couldNotStart: boolean;
  readonly canTryAgain: boolean;
  readonly onHand: boolean;
  readonly resumable: boolean;
  readonly resumesAt: Option.Option<DateTime.Utc>;
}

const titleOf = (failed: FailedRun): string => {
  if (failed.couldNotStart) {
    return "This thread could not start.";
  }

  return failed.onHand && failed.failure === "unknown"
    ? "How this thread's last run ended is not known."
    : "This thread's last run failed.";
};

const failedRunOf =
  (threadId: ThreadId) =>
  (thread: ThreadRecord): Option.Option<FailedRun> =>
    thread.run.activity === "failed"
      ? Option.map(thread.run.errorClass, (failure) => ({
          failureKey: { runId: thread.run.runId, endedAt: thread.run.endedAt },
          failure,
          providerWords: thread.run.errorDetail,
          model: thread.model,
          archived: thread.archived,
          couldNotStart: couldNotStart(threadId, thread.run),
          canTryAgain: canRetryLaunch(thread),
          onHand: thread.workspace._tag === "HandFolder",
          resumable: Option.isSome(limitedRunOf(thread, threadId)),
          resumesAt: Option.flatMap(thread.run.runId, (runId) =>
            Option.map(armedFor(thread, runId), (armed) => armed.at)
          ),
        }))
      : Option.none();

const usageLimited = (thread: ThreadRecord): boolean =>
  thread.run.activity === "failed" &&
  Option.contains(thread.run.errorClass, "usage_limit");

const RunBannerDef = Html.component({
  name: "RunBanner",
  props: RunBannerProps,
  model: RunBannerModel,
  message: RunBannerMessage,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    usage: {
      query: CairnUi.UsagePageView,
      args: ({ queries }) =>
        Option.exists(threadOf(queries.detail), usageLimited)
          ? { key: BRAIN_KEY }
          : undefined,
    },
  },
});

const sameFailure = (
  held: Option.Option<FailureKey>,
  failureKey: FailureKey
): boolean => Option.exists(held, (shown) => Equal.equals(shown, failureKey));

const handleClickedContinue = RunBannerDef.update(
  "ClickedContinue",
  ($, { failureKey }) =>
    sameFailure($.model.continuing, failureKey)
      ? $.model
      : $.evolve({
          continuing: Option.some(failureKey),
          refusal: Option.none(),
        }).run(
          MintId.make({ prefix: "msg" }).pipe(
            Command.map((requestId) =>
              RunBannerMessage.MintedContinue({ failureKey, requestId })
            )
          )
        )
);

const handleMintedContinue = RunBannerDef.update(
  "MintedContinue",
  ($, { failureKey, requestId }) =>
    $.run(
      SubmitTurn.make({
        brainId: $.props.brainId,
        threadId: $.props.threadId,
        text: "",
        requestId: RequestId.make(requestId),
        continue: true,
      }).pipe(
        Command.match({
          onSuccess: () => RunBannerMessage.ContinueAccepted(),
          onFailure: (failure) =>
            RunBannerMessage.ContinueFailed({
              failureKey,
              reason:
                failure._tag === "AttachmentsUnavailable"
                  ? "The brain refused the attachments."
                  : callFailureText(failure),
            }),
        })
      )
    )
);

const handleContinueFailed = RunBannerDef.update(
  "ContinueFailed",
  ($, { failureKey, reason }) =>
    $.evolve({
      continuing: Option.none(),
      refusal: Option.some({ failureKey, reason }),
    })
);

const handleClickedTryAgain = RunBannerDef.update(
  "ClickedTryAgain",
  ($, { failureKey }) =>
    sameFailure($.model.retrying, failureKey)
      ? $.model
      : $.evolve({
          retrying: Option.some(failureKey),
          refusal: Option.none(),
        }).run(
          CairnUi.RetryLaunch.make({
            input: { threadId: $.props.threadId },
          }).pipe(
            Command.match({
              onSuccess: () => RunBannerMessage.TryAgainAccepted(),
              onFailure: (failure) =>
                RunBannerMessage.TryAgainFailed({
                  failureKey,
                  reason: commandFailureText(failure),
                }),
            })
          )
        )
);

const handleTryAgainFailed = RunBannerDef.update(
  "TryAgainFailed",
  ($, { failureKey, reason }) =>
    $.evolve({
      retrying: Option.none(),
      refusal: Option.some({ failureKey, reason }),
    })
);

const handleClickedLimitResume = RunBannerDef.update(
  "ClickedLimitResume",
  ($, { failureKey, arm }) => {
    if (sameFailure($.model.changingResume, failureKey)) {
      return $.model;
    }

    const input = { input: { threadId: $.props.threadId } };
    const outcome = {
      onSuccess: () => RunBannerMessage.LimitResumeChanged(),
      onFailure: (failure: CommandFailure) =>
        RunBannerMessage.LimitResumeFailed({
          failureKey,
          reason: commandFailureText(failure),
        }),
    };
    const changing = $.evolve({
      changingResume: Option.some(failureKey),
      refusal: Option.none(),
    });

    return arm
      ? changing.run(
          CairnUi.ArmLimitResume.make(input).pipe(Command.match(outcome))
        )
      : changing.run(
          CairnUi.DisarmLimitResume.make(input).pipe(Command.match(outcome))
        );
  }
);

const handleLimitResumeFailed = RunBannerDef.update(
  "LimitResumeFailed",
  ($, { failureKey, reason }) =>
    $.evolve({
      changingResume: Option.none(),
      refusal: Option.some({ failureKey, reason }),
    })
);

const handleClickedDismiss = RunBannerDef.update(
  "ClickedDismiss",
  ($, { failureKey }) =>
    $.evolve({ dismissed: Option.some(failureKey), refusal: Option.none() })
);

const usageResetFrom = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<UsagePage> },
    unknown
  >,
  model: ThreadRecord["model"]
): Option.Option<DateTime.Utc> =>
  AsyncResult.isSuccess(result)
    ? Option.flatMap(result.value.state, (page) =>
        exhaustedWindowReset(page, model)
      )
    : Option.none();

const failureSentence = (
  failed: FailedRun,
  reset: Option.Option<DateTime.Utc>
): string => {
  if (failed.failure !== "usage_limit") {
    return runFailureText(failed.failure);
  }

  if (Option.isSome(failed.resumesAt)) {
    return usageLimitResumeText(failed.resumesAt.value, LOCAL_ZONE);
  }

  return Option.isSome(reset)
    ? usageLimitResetText(reset.value, LOCAL_ZONE)
    : runFailureText(failed.failure);
};

const runDetailOf = (
  failed: FailedRun,
  reset: Option.Option<DateTime.Utc>
): string =>
  failed.onHand && Option.isSome(failed.providerWords)
    ? failed.providerWords.value
    : [
        failureSentence(failed, reset),
        ...Option.toArray(Option.map(failed.providerWords, providerWordsText)),
      ].join(" ");

const launchDetailOf = (failed: FailedRun): string =>
  Option.getOrElse(failed.providerWords, () =>
    launchFailureText(failed.failure)
  );

const tryAgainButton = (
  h: Html.H<RunBannerMessage>,
  model: RunBannerModel,
  failed: FailedRun
) =>
  Button(
    h,
    {
      ...buttonDefaults<RunBannerMessage>(),
      size: "small",
      isBusy: sameFailure(model.retrying, failed.failureKey),
      onPress: Option.some(
        RunBannerMessage.ClickedTryAgain({ failureKey: failed.failureKey })
      ),
    },
    ["Try again"]
  );

const continueButton = (
  h: Html.H<RunBannerMessage>,
  model: RunBannerModel,
  failed: FailedRun
) =>
  Button(
    h,
    {
      ...buttonDefaults<RunBannerMessage>(),
      size: "small",
      isBusy: sameFailure(model.continuing, failed.failureKey),
      onPress: Option.some(
        RunBannerMessage.ClickedContinue({
          failureKey: failed.failureKey,
        })
      ),
    },
    ["Continue"]
  );

const limitResumeButton = (
  h: Html.H<RunBannerMessage>,
  model: RunBannerModel,
  failed: FailedRun
) =>
  Button(
    h,
    {
      ...buttonDefaults<RunBannerMessage>(),
      size: "small",
      variant: "ghost",
      isBusy: sameFailure(model.changingResume, failed.failureKey),
      onPress: Option.some(
        RunBannerMessage.ClickedLimitResume({
          failureKey: failed.failureKey,
          arm: Option.isNone(failed.resumesAt),
        })
      ),
    },
    [Option.isSome(failed.resumesAt) ? "Cancel auto-resume" : "Resume at reset"]
  );

const offersTryAgain = (failed: FailedRun): boolean =>
  failed.couldNotStart && failed.canTryAgain;

const offersContinue = (failed: FailedRun): boolean =>
  !failed.couldNotStart && !failed.archived && !failed.onHand;

const hiddenBy = (model: RunBannerModel, failed: FailedRun): boolean =>
  !offersTryAgain(failed) && sameFailure(model.dismissed, failed.failureKey);

export const RunBannerNoDeps = RunBannerDef.make({
  init: () => ({
    dismissed: Option.none(),
    continuing: Option.none(),
    retrying: Option.none(),
    changingResume: Option.none(),
    refusal: Option.none(),
  }),
  update: {
    ClickedContinue: handleClickedContinue,
    MintedContinue: handleMintedContinue,
    ContinueAccepted: ($) => $.model,
    ContinueFailed: handleContinueFailed,
    ClickedDismiss: handleClickedDismiss,
    ClickedTryAgain: handleClickedTryAgain,
    TryAgainAccepted: ($) => $.evolve({ retrying: Option.none() }),
    TryAgainFailed: handleTryAgainFailed,
    ClickedLimitResume: handleClickedLimitResume,
    LimitResumeChanged: ($) => $.evolve({ changingResume: Option.none() }),
    LimitResumeFailed: handleLimitResumeFailed,
  },
  view: (h, model) => {
    const shown = Option.filter(
      Option.flatMap(threadOf(h.queries.detail), failedRunOf(h.props.threadId)),
      (failed) => !hiddenBy(model, failed)
    );

    if (Option.isNone(shown)) {
      return h.div.class("contents");
    }

    const failed = shown.value;
    const reset =
      failed.failure === "usage_limit"
        ? usageResetFrom(h.queries.usage, failed.model)
        : Option.none();
    const detail = failed.couldNotStart
      ? launchDetailOf(failed)
      : runDetailOf(failed, reset);
    const refusal = Option.filter(model.refusal, (refused) =>
      Equal.equals(refused.failureKey, failed.failureKey)
    );
    const dismiss = IconButton(
      h,
      {
        ...buttonDefaults<RunBannerMessage>(),
        size: "small",
        variant: "ghost",
        onPress: Option.some(
          RunBannerMessage.ClickedDismiss({ failureKey: failed.failureKey })
        ),
      },
      "Dismiss",
      Icon(h, "X", "small")
    );

    return h.div.class("contents").children(
      h.div
        .class("flex flex-col gap-(--space-1) px-(--space-4) pb-(--space-2)")
        .children(
          Banner(h, {
            tone: "failed",
            mark: Option.none(),
            title: titleOf(failed),
            detail: Option.some(detail),
            actions: [
              ...(offersTryAgain(failed)
                ? [tryAgainButton(h, model, failed)]
                : []),
              ...(failed.resumable
                ? [limitResumeButton(h, model, failed)]
                : []),
              ...(offersContinue(failed)
                ? [continueButton(h, model, failed)]
                : []),
              ...(offersTryAgain(failed) ? [] : [dismiss]),
            ],
          }),
          Option.isSome(refusal) &&
            h.p
              .attrs({ role: "alert", "data-slot": "run-banner-error" })
              .class("text-tone-failed", TYPE.small)
              .children(refusal.value.reason)
        )
    );
  },
});
