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

import type { Status } from "../../kit/Badge.ts";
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
  threadStandingOf,
  usageLimitResetText,
  usageLimitResumeText,
  withoutOutcomeLead,
} from "../Describe.ts";
import type { CommandFailure } from "../Describe.ts";
import {
  handRunLines,
  handStandingOf,
  isCorrected,
  lostLinkDetail,
  standingStatus,
} from "../HandStanding.ts";
import type { HandStanding } from "../HandStanding.ts";
import { MachinePlace } from "../machines/MachinePlace.ts";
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
  ToggledWhole: { failureKey: FailureKey },
});

export type RunBannerMessage = typeof RunBannerMessage.Type;

export const RunBannerProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  place: Schema.optionalKey(MachinePlace),
});

export const RunBannerModel = Schema.Struct({
  dismissed: Schema.Option(FailureKey),
  continuing: Schema.Option(FailureKey),
  retrying: Schema.Option(FailureKey),
  changingResume: Schema.Option(FailureKey),
  whole: Schema.Option(FailureKey),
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
  readonly run: ThreadRecord["run"];
  readonly standing: Option.Option<HandStanding>;
  readonly resumable: boolean;
  readonly resumesAt: Option.Option<DateTime.Utc>;
}

const titleOf = (failed: FailedRun): string => {
  if (failed.couldNotStart) {
    return "This thread could not start.";
  }

  return Option.match(failed.standing, {
    onNone: () => "This thread's last run failed.",
    onSome: (standing) => `${standingStatus(standing).word}.`,
  });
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
          run: thread.run,
          standing: threadStandingOf(threadId, thread),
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

const FIRST_SENTENCE = /^.*?[.!?](?=\s)/su;

export const leadingSentence = (text: string): string =>
  FIRST_SENTENCE.exec(text)?.[0] ?? text;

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

const wholeButton = (
  h: Html.H<RunBannerMessage>,
  failed: FailedRun,
  whole: boolean
) =>
  Button(
    h,
    {
      ...buttonDefaults<RunBannerMessage>(),
      size: "small",
      variant: "ghost",
      label: Option.some(whole ? "Less about this run" : "More about this run"),
      onPress: Option.some(
        RunBannerMessage.ToggledWhole({ failureKey: failed.failureKey })
      ),
    },
    [whole ? "Less" : "More"]
  );

const offersTryAgain = (failed: FailedRun): boolean =>
  failed.couldNotStart && failed.canTryAgain;

const offersContinue = (failed: FailedRun): boolean =>
  !failed.couldNotStart && !failed.archived && !failed.onHand;

interface HandNotice {
  readonly status: Status;
  readonly lines: ReadonlyArray<string>;
  readonly dismisses: Option.Option<FailureKey>;
}

const CORRECTED: Status = {
  tone: "neutral",
  mark: "info",
  word: "Outcome corrected",
};

const UNCONFIRMED: Status = {
  tone: "waiting",
  mark: "warning",
  word: "End not confirmed",
};

const handNoticeOf = (
  { run }: ThreadRecord,
  title: string
): Option.Option<HandNotice> => {
  const lines = handRunLines(run, title);

  if (lines.length === 0) {
    return Option.none();
  }

  const live = Option.map(
    Option.filter(
      handStandingOf(run, true),
      (standing) => standing !== "stopped"
    ),
    standingStatus
  );

  if (Option.isSome(live)) {
    return Option.map(lostLinkDetail(run), (detail) => ({
      status: live.value,
      lines: [...lines, detail],
      dismisses: Option.none(),
    }));
  }

  return Option.some({
    status: isCorrected(run) ? CORRECTED : UNCONFIRMED,
    lines,
    dismisses: Option.some({ runId: run.runId, endedAt: run.endedAt }),
  });
};

const dismissButton = (h: Html.H<RunBannerMessage>, failureKey: FailureKey) =>
  IconButton(
    h,
    {
      ...buttonDefaults<RunBannerMessage>(),
      size: "small",
      variant: "ghost",
      onPress: Option.some(RunBannerMessage.ClickedDismiss({ failureKey })),
    },
    "Dismiss",
    Icon(h, "X", "small")
  );

const BANNER_STACK =
  "flex flex-col gap-(--space-1) px-(--space-4) pb-(--space-2)";

const handNotice = (
  h: Html.H<RunBannerMessage>,
  { dismisses, lines, status }: HandNotice
) =>
  h.div.class("contents").children(
    h.div
      .attr("data-slot", "hand-notice")
      .class(BANNER_STACK)
      .children(
        Banner(h, {
          tone: status.tone,
          mark: Option.some(status.mark),
          title: `${status.word}.`,
          detail: Option.some(lines.join(" ")),
          actions: Option.toArray(
            Option.map(dismisses, (key) => dismissButton(h, key))
          ),
        })
      )
  );

const hiddenBy = (model: RunBannerModel, failed: FailedRun): boolean =>
  !offersTryAgain(failed) && sameFailure(model.dismissed, failed.failureKey);

export const RunBannerNoDeps = RunBannerDef.make({
  init: () => ({
    dismissed: Option.none(),
    continuing: Option.none(),
    retrying: Option.none(),
    changingResume: Option.none(),
    whole: Option.none(),
    refusal: Option.none(),
  }),
  update: {
    ToggledWhole: ($, { failureKey }) =>
      $.evolve({
        whole: sameFailure($.model.whole, failureKey)
          ? Option.none()
          : Option.some(failureKey),
      }),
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
    const thread = threadOf(h.queries.detail);
    const shown = Option.flatMap(thread, failedRunOf(h.props.threadId));
    const machine = h.props.place?.title ?? "That machine";

    if (Option.isNone(shown)) {
      const notice = Option.filter(
        Option.flatMap(thread, (known) => handNoticeOf(known, machine)),
        ({ dismisses }) =>
          !Option.exists(dismisses, (key) => sameFailure(model.dismissed, key))
      );

      return Option.isSome(notice)
        ? handNotice(h, notice.value)
        : h.div.class("contents");
    }

    const failed = shown.value;

    if (hiddenBy(model, failed)) {
      return h.div.class("contents");
    }

    const reset =
      failed.failure === "usage_limit"
        ? usageResetFrom(h.queries.usage, failed.model)
        : Option.none();
    const told = failed.couldNotStart
      ? launchDetailOf(failed)
      : Option.match(failed.standing, {
          onNone: () => runDetailOf(failed, reset),
          onSome: () => withoutOutcomeLead(runDetailOf(failed, reset)),
        });
    const lead = leadingSentence(told);
    const folds = Option.isSome(failed.standing) && lead !== told;
    const whole = sameFailure(model.whole, failed.failureKey);
    const detail = folds && !whole ? lead : told;
    const look = Option.map(failed.standing, standingStatus);
    const lines = failed.onHand ? handRunLines(failed.run, machine) : [];
    const refusal = Option.filter(model.refusal, (refused) =>
      Equal.equals(refused.failureKey, failed.failureKey)
    );
    const dismiss = dismissButton(h, failed.failureKey);

    return h.div.class("contents").children(
      h.div.class(BANNER_STACK).children(
        Banner(h, {
          tone: Option.match(look, {
            onNone: () => "failed" as const,
            onSome: ({ tone }) => tone,
          }),
          mark: Option.map(look, ({ mark }) => mark),
          title: titleOf(failed),
          detail: Option.some([detail, ...lines].join(" ")),
          actions: [
            ...(offersTryAgain(failed)
              ? [tryAgainButton(h, model, failed)]
              : []),
            ...(failed.resumable ? [limitResumeButton(h, model, failed)] : []),
            ...(offersContinue(failed)
              ? [continueButton(h, model, failed)]
              : []),
            ...(folds ? [wholeButton(h, failed, whole)] : []),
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
