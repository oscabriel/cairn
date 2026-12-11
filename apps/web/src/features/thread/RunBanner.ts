import { canRetryLaunch, couldNotStart } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BRAIN_KEY, BrainId, RunId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import type { RunFailureClass } from "@cairn/domain/Types";
import type { UsagePage } from "@cairn/domain/views/UsagePageView";
import { Array as Arr, DateTime, Equal, Option, Schema } from "effect";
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
} from "../Describe.ts";
import { threadOf } from "./ThreadDetailResult.ts";
import { LOCAL_ZONE } from "./TimeFormat.ts";

const FailedRunKey = Schema.Option(RunId);

export const RunBannerMessage = UiSchema.TaggedEnum({
  ClickedContinue: { runId: FailedRunKey },
  MintedContinue: { runId: FailedRunKey, requestId: Schema.String },
  ContinueAccepted: {},
  ContinueFailed: { runId: FailedRunKey, reason: Schema.String },
  ClickedDismiss: { runId: FailedRunKey },
  ClickedTryAgain: { runId: FailedRunKey },
  TryAgainAccepted: {},
  TryAgainFailed: { runId: FailedRunKey, reason: Schema.String },
});

export type RunBannerMessage = typeof RunBannerMessage.Type;

export const RunBannerProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export const RunBannerModel = Schema.Struct({
  dismissed: Schema.Option(FailedRunKey),
  continuing: Schema.Option(FailedRunKey),
  retrying: Schema.Option(FailedRunKey),
  refusal: Schema.Option(
    Schema.Struct({ runId: FailedRunKey, reason: Schema.String })
  ),
});

export type RunBannerModel = typeof RunBannerModel.Type;

interface FailedRun {
  readonly runId: Option.Option<RunId>;
  readonly failure: RunFailureClass;
  readonly providerWords: Option.Option<string>;
  readonly model: ThreadRecord["model"];
  readonly archived: boolean;
  readonly couldNotStart: boolean;
  readonly canTryAgain: boolean;
}

const failedRunOf =
  (threadId: ThreadId) =>
  (thread: ThreadRecord): Option.Option<FailedRun> =>
    thread.run.activity === "failed"
      ? Option.map(thread.run.errorClass, (failure) => ({
          runId: thread.run.runId,
          failure,
          providerWords: thread.run.errorDetail,
          model: thread.model,
          archived: thread.archived,
          couldNotStart: couldNotStart(threadId, thread.run),
          canTryAgain: canRetryLaunch(thread),
        }))
      : Option.none();

const providerOfModel = (model: ThreadRecord["model"]): Option.Option<string> =>
  Option.flatMap(model, (spec) =>
    Option.fromUndefinedOr(spec.split("/").at(0))
  );

const usageResetOf = (
  page: UsagePage,
  model: ThreadRecord["model"]
): Option.Option<DateTime.Utc> => {
  const provider = providerOfModel(model);
  const resets = page.providers
    .filter((usage) => Option.contains(provider, usage.provider))
    .flatMap((usage) => usage.planWindows)
    .filter((window) => window.exhausted)
    .flatMap((window) => Option.toArray(window.resetsAt));

  return Arr.last(Arr.sort(resets, DateTime.Order));
};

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

const sameRun = (
  held: Option.Option<Option.Option<RunId>>,
  runId: Option.Option<RunId>
): boolean => Option.exists(held, (shown) => Equal.equals(shown, runId));

const handleClickedContinue = RunBannerDef.update(
  "ClickedContinue",
  ($, { runId }) =>
    sameRun($.model.continuing, runId)
      ? $.model
      : $.evolve({
          continuing: Option.some(runId),
          refusal: Option.none(),
        }).run(
          MintId.make({ prefix: "msg" }).pipe(
            Command.map((requestId) =>
              RunBannerMessage.MintedContinue({ runId, requestId })
            )
          )
        )
);

const handleMintedContinue = RunBannerDef.update(
  "MintedContinue",
  ($, { runId, requestId }) =>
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
              runId,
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
  ($, { runId, reason }) =>
    $.evolve({
      continuing: Option.none(),
      refusal: Option.some({ runId, reason }),
    })
);

const handleClickedTryAgain = RunBannerDef.update(
  "ClickedTryAgain",
  ($, { runId }) =>
    sameRun($.model.retrying, runId)
      ? $.model
      : $.evolve({
          retrying: Option.some(runId),
          refusal: Option.none(),
        }).run(
          CairnUi.RetryLaunch.make({
            input: { threadId: $.props.threadId },
          }).pipe(
            Command.match({
              onSuccess: () => RunBannerMessage.TryAgainAccepted(),
              onFailure: (failure) =>
                RunBannerMessage.TryAgainFailed({
                  runId,
                  reason: commandFailureText(failure),
                }),
            })
          )
        )
);

const handleTryAgainFailed = RunBannerDef.update(
  "TryAgainFailed",
  ($, { runId, reason }) =>
    $.evolve({
      retrying: Option.none(),
      refusal: Option.some({ runId, reason }),
    })
);

const handleClickedDismiss = RunBannerDef.update(
  "ClickedDismiss",
  ($, { runId }) =>
    $.evolve({ dismissed: Option.some(runId), refusal: Option.none() })
);

const usageResetFrom = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<UsagePage> },
    unknown
  >,
  model: ThreadRecord["model"]
): Option.Option<DateTime.Utc> =>
  AsyncResult.isSuccess(result)
    ? Option.flatMap(result.value.state, (page) => usageResetOf(page, model))
    : Option.none();

const failureSentence = (
  failed: FailedRun,
  reset: Option.Option<DateTime.Utc>
): string =>
  failed.failure === "usage_limit" && Option.isSome(reset)
    ? usageLimitResetText(reset.value, LOCAL_ZONE)
    : runFailureText(failed.failure);

const runDetailOf = (
  failed: FailedRun,
  reset: Option.Option<DateTime.Utc>
): string =>
  [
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
      isBusy: sameRun(model.retrying, failed.runId),
      onPress: Option.some(
        RunBannerMessage.ClickedTryAgain({ runId: failed.runId })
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
      isBusy: sameRun(model.continuing, failed.runId),
      onPress: Option.some(
        RunBannerMessage.ClickedContinue({
          runId: failed.runId,
        })
      ),
    },
    ["Continue"]
  );

const offersTryAgain = (failed: FailedRun): boolean =>
  failed.couldNotStart && failed.canTryAgain;

const offersContinue = (failed: FailedRun): boolean =>
  !failed.couldNotStart && !failed.archived;

export const RunBannerNoDeps = RunBannerDef.make({
  init: () => ({
    dismissed: Option.none(),
    continuing: Option.none(),
    retrying: Option.none(),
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
  },
  view: (h, model) => {
    const shown = Option.filter(
      Option.flatMap(threadOf(h.queries.detail), failedRunOf(h.props.threadId)),
      (failed) => !sameRun(model.dismissed, failed.runId)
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
      Equal.equals(refused.runId, failed.runId)
    );
    const dismiss = IconButton(
      h,
      {
        ...buttonDefaults<RunBannerMessage>(),
        size: "small",
        variant: "ghost",
        onPress: Option.some(
          RunBannerMessage.ClickedDismiss({ runId: failed.runId })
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
            title: failed.couldNotStart
              ? "This thread could not start."
              : "This thread's last run failed.",
            detail: Option.some(detail),
            actions: [
              ...(offersTryAgain(failed)
                ? [tryAgainButton(h, model, failed)]
                : []),
              ...(offersContinue(failed)
                ? [continueButton(h, model, failed)]
                : []),
              dismiss,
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
