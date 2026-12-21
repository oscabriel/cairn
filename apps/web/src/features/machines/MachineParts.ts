import type { HandReadiness } from "@cairn/domain/HandStatus";
import type { BrainId, ThreadId } from "@cairn/domain/Ids";
import { threadPath } from "@cairn/domain/ThreadAddress";
import { Effect, Option } from "effect";
import { Mount } from "effect/ui";
import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import { StatusBadge } from "../../kit/Badge.ts";
import type { Status } from "../../kit/Badge.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import type { ButtonVariant } from "../../kit/Button.ts";
import {
  classNames,
  FOCUS_RING,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { StatusGlyph } from "../../kit/Icons.ts";
import { callFailureText } from "../Describe.ts";
import type { CallFailure } from "../Describe.ts";
import { onPlace } from "./MachinePlace.ts";
import type { MachinePlace } from "./MachinePlace.ts";
import { readinessStatus } from "./MachineStatus.ts";

export const TOUCH_CONTROLS =
  "max-md:[&_button]:min-h-(--hit-target) max-md:[&_button]:min-w-(--hit-target) max-md:[&_input]:min-h-(--hit-target) max-md:[&_select]:min-h-(--hit-target) max-md:[&_summary]:min-h-(--hit-target)";

export const CODE_TEXT = classNames(
  "break-all font-(family-name:--font-code)",
  TYPE.micro
);

const SAID_BY_THE_BRAIN: ReadonlySet<string> = new Set([
  "hand_exists",
  "hand_name_taken",
  "hand_not_found",
  "hand_removed",
  "hand_unreachable",
  "hand_untrusted",
  "hand_unknown",
  "hand_changed",
  "project_not_found",
  "folder_missing",
  "folder_not_directory",
  "folder_unreadable",
  "folder_unknown",
]);

export const refusalCodeOf = (failure: CallFailure): string =>
  Option.getOrElse(failure.code ?? Option.none(), () => "");

export const handFailureText = (failure: CallFailure): string =>
  SAID_BY_THE_BRAIN.has(refusalCodeOf(failure))
    ? Option.getOrElse(failure.detail ?? Option.none(), () =>
        callFailureText(failure)
      )
    : callFailureText(failure);

export const FocusWasLost = Mount.make(
  "FocusWasLost",
  {},
  (node: HTMLElement) =>
    Effect.sync(() => {
      const { activeElement, body } = node.ownerDocument;

      return activeElement === null || activeElement === body;
    })
);

export const press = <Msg>(
  h: Html.H<Msg>,
  label: string,
  message: Msg,
  options: {
    readonly variant?: ButtonVariant;
    readonly busy?: boolean;
    readonly disabled?: boolean;
    readonly name?: string;
    readonly describedBy?: string;
    readonly ref?: Renderer.Ref<HTMLButtonElement>;
  } = {}
) =>
  Button(
    h,
    {
      ...buttonDefaults<Msg>(),
      size: "small",
      variant: options.variant ?? "secondary",
      isBusy: options.busy ?? false,
      isDisabled: options.disabled ?? false,
      label: Option.fromUndefinedOr(options.name),
      element: Option.some(
        (options.ref === undefined ? h.button : h.button.ref(options.ref)).attr(
          "aria-describedby",
          options.describedBy
        )
      ),
      onPress: Option.some(message),
    },
    [label]
  );

export const problemLine = <Msg>(
  h: Html.H<Msg>,
  slot: string,
  problem: Option.Option<string>
) =>
  Option.isSome(problem) &&
  h.p
    .attrs({ role: "alert", "data-slot": slot })
    .class(
      "flex items-start gap-(--space-1) text-tone-failed [overflow-wrap:anywhere]",
      TYPE.small
    )
    .children(
      StatusGlyph(h, "failed", "small"),
      h.span.class("min-w-0").children(problem.value)
    );

export const noticeLine = <Msg>(
  h: Html.H<Msg>,
  slot: string,
  notice: Option.Option<string>
) =>
  Option.isSome(notice) &&
  h.p
    .attrs({ role: "status", "data-slot": slot })
    .class(
      "flex items-start gap-(--space-1) text-ink-2 [overflow-wrap:anywhere]",
      TYPE.small
    )
    .children(
      StatusGlyph(h, "done", "small"),
      h.span.class("min-w-0").children(notice.value)
    );

export const checkedLine = <Msg>(
  h: Html.H<Msg>,
  slot: string,
  readiness: Option.Option<HandReadiness>
) =>
  Option.isSome(readiness) &&
  h.p
    .attrs({ role: "status", "data-slot": slot })
    .class("flex flex-wrap items-center gap-(--space-2) text-ink-2", TYPE.small)
    .children(
      h.span.children("Checked:"),
      " ",
      StatusBadge(h, readinessStatus(readiness.value))
    );

export const childPlace = <Msg>(
  h: Html.H<Msg>,
  place: Option.Option<MachinePlace>
) =>
  Option.isSome(place) &&
  h.span
    .attr("data-slot", "child-place")
    .class("min-w-0 truncate text-ink-3", TYPE.small)
    .children(onPlace(place.value));

export const statusRow = <Msg>(
  h: Html.H<Msg>,
  slot: string,
  label: string,
  status: Status,
  said: Option.Option<string> = Option.none()
) =>
  h.div
    .attr("data-slot", slot)
    .class(
      "flex min-w-0 flex-wrap items-start gap-x-(--space-2) gap-y-(--space-1)",
      TYPE.small
    )
    .children(
      h.dt
        .class("flex min-h-6 w-20 shrink-0 items-center text-ink-3")
        .children(label),
      h.dd
        .class(
          "flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-(--space-2) gap-y-(--space-1) text-ink-2"
        )
        .children(
          StatusBadge(h, status),
          Option.isSome(said) &&
            h.span
              .class("min-w-0 [overflow-wrap:anywhere]")
              .children(said.value)
        )
    );

export const confirmRow = <Msg>(
  h: Html.H<Msg>,
  input: {
    readonly slot: string;
    readonly label: string;
    readonly text: string;
    readonly keep: string;
    readonly confirm: string;
    readonly busy: boolean;
    readonly keepRef?: Renderer.Ref<HTMLButtonElement>;
    readonly onKeep: Msg;
    readonly onConfirm: Msg;
  }
) =>
  h.div
    .key(input.slot)
    .attrs({
      role: "group",
      "aria-label": input.label,
      "data-slot": input.slot,
    })
    .class(
      "flex min-w-0 flex-wrap items-center gap-(--space-2) rounded-(--radius-small) bg-select-1 px-3 py-2"
    )
    .children(
      h.p
        .class(
          "min-w-0 flex-1 basis-60 text-ink-2 [overflow-wrap:anywhere]",
          TYPE.small
        )
        .children(input.text),
      h.span.class("ms-auto inline-flex items-center gap-(--space-2)").children(
        press(h, input.keep, input.onKeep, {
          variant: "ghost",
          ...(input.keepRef === undefined ? {} : { ref: input.keepRef }),
        }),
        press(h, input.confirm, input.onConfirm, {
          variant: "danger",
          busy: input.busy,
        })
      )
    );

export const heldLine = <Msg>(
  h: Html.H<Msg>,
  input: {
    readonly brainId: BrainId;
    readonly message: string;
    readonly threads: ReadonlyArray<{
      readonly threadId: ThreadId;
      readonly title: string;
    }>;
    readonly onOpen: (threadId: ThreadId) => Msg;
  }
) =>
  h.div
    .attrs({ role: "alert", "data-slot": "hand-held" })
    .class(
      "flex min-w-0 flex-col gap-(--space-1) rounded-(--radius-small) bg-tone-waiting-wash px-3 py-2",
      TYPE.small
    )
    .children(
      h.p
        .class("flex items-start gap-(--space-1) text-ink-1")
        .children(
          StatusGlyph(h, "warning", "small"),
          h.span.class("min-w-0").children(input.message)
        ),
      h.ul.children(
        input.threads.map(({ threadId, title }) =>
          h.li
            .key(threadId)
            .class("flex min-w-0")
            .children(
              h.a
                .attr("href", threadPath(input.brainId, threadId))
                .class(
                  classNames(
                    "flex min-w-0 items-center rounded-(--radius-small) text-accent-text underline-offset-2 hover:underline max-md:min-h-(--hit-target)",
                    FOCUS_RING
                  ),
                  WEIGHT_MEDIUM
                )
                .on("click", input.onOpen(threadId), { preventDefault: true })
                .children(h.span.class("min-w-0 truncate").children(title))
            )
        )
      )
    );
