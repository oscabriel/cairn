import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE, WEIGHT_STRONG } from "../../kit/Classes.ts";
import { DelayedStatus } from "../../kit/DelayedStatus.ts";
import type { TranscriptUnavailable } from "../../queries/TranscriptQuery.ts";

export const MISSING_THREAD_TITLE = "This thread is not on this brain";

export const isThreadMissing = <A>(
  result: AsyncResult.AsyncResult<A, TranscriptUnavailable>
): boolean =>
  Option.exists(
    AsyncResult.error(result),
    (unavailable) => unavailable.reason === "thread_missing"
  );

export const transcriptOpening = <Msg>(h: Html.H<Msg>) =>
  DelayedStatus(h, {
    key: "transcript-opening",
    props: { status: Option.some("opening") },
    view: ({ shown }) =>
      h.p
        .attrs({ "data-slot": "transcript-opening", role: "status" })
        .class("flex-1 px-(--space-4) py-(--space-6) text-ink-3")
        .children(Option.isSome(shown) ? "Opening the transcript" : ""),
  });

export const missingThread = <Msg>(h: Html.H<Msg>, onBack: Msg) =>
  h.section
    .attrs({ "data-slot": "thread-missing", role: "alert" })
    .class(
      "flex flex-1 flex-col items-start gap-(--space-3) px-(--space-4) py-(--space-6)"
    )
    .children(
      h.h2
        .class("text-ink-1", TYPE.title, WEIGHT_STRONG)
        .children(MISSING_THREAD_TITLE),
      h.p
        .class("text-ink-2")
        .children(
          "It was deleted, or the link names a thread from another brain."
        ),
      Button(
        h,
        {
          ...buttonDefaults<Msg>(),
          variant: "secondary",
          onPress: Option.some(onBack),
        },
        ["Back to the project thread"]
      )
    );

export const transcriptUnopened = <Msg>(
  h: Html.H<Msg>,
  missing: boolean,
  onBack: Msg
) =>
  missing
    ? missingThread(h, onBack)
    : h.p
        .attr("role", "alert")
        .class("flex-1 px-(--space-4) py-(--space-6) text-tone-failed")
        .children("The transcript could not be opened.");
