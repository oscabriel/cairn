import {
  HOLD_LABELS,
  ThreadHold,
  threadHold,
} from "@cairn/client-logic/ThreadState";
import { ThreadShell } from "@cairn/protocol/Shell";
import { Option, Schema } from "effect";
import type { Html } from "effect/ui/html";

import { formatDayTime } from "../settings/Time.ts";
import { banner } from "../ui/Banner.ts";
import type { Child } from "../ui/Child.ts";
import type { Tone } from "../ui/Tone.ts";
import { toneOfThreadTone } from "../ui/Tone.ts";

export const Model = Schema.Struct({ thread: Schema.Option(ThreadShell) });

export type Model = typeof Model.Type;

export const initial: Model = { thread: Option.none() };

type H<Msg> = Html.H<Msg>;

const toneOf = (tag: ThreadHold["_tag"]): Tone =>
  toneOfThreadTone(HOLD_LABELS[tag].tone);

const wrap = <Msg>(h: H<Msg>, kind: string, body: Child<Msg>) =>
  h.div
    .attr("data-testid", "thread-hold")
    .attr("data-hold", kind)
    .class("mx-auto w-full max-w-(--lane-width) px-(--space-3) pt-(--space-2)")
    .children(body);

const content = <Msg>(h: H<Msg>, thread: Option.Option<ThreadShell>) =>
  Option.match(Option.flatMap(thread, threadHold), {
    onNone: () => null,
    onSome: (hold) =>
      ThreadHold.$match(hold, {
        Limited: ({ resetsAt }) =>
          wrap(
            h,
            "limited",
            banner(h, {
              tone: toneOf("Limited"),
              mark: Option.some(HOLD_LABELS.Limited.mark),
              title: HOLD_LABELS.Limited.word,
              detail: Option.some(
                Option.match(resetsAt, {
                  onNone: () =>
                    "The model plan's usage limit was reached. Send again once it resets.",
                  onSome: (at) =>
                    `The model plan's usage limit was reached. It resets ${formatDayTime(at)}.`,
                })
              ),
              actions: [],
            })
          ),
        WaitingForSlot: () =>
          wrap(
            h,
            "claude-slot",
            banner(h, {
              tone: toneOf("WaitingForSlot"),
              mark: Option.some(HOLD_LABELS.WaitingForSlot.mark),
              title: HOLD_LABELS.WaitingForSlot.word,
              detail: Option.some("This thread is waiting for a Claude slot."),
              actions: [],
            })
          ),
      }),
  });

export const holdBanner = <Msg>(
  h: H<Msg>,
  thread: Option.Option<ThreadShell>
) =>
  h.div
    .attr("data-slot", "thread-hold-slot")
    .class("contents")
    .children(content(h, thread));

export const view = <Msg>(h: H<Msg>, model: Model) =>
  holdBanner(h, model.thread);
