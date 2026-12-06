import type { ControlsMeasurement } from "@cairn/client-logic/FooterLayout";
import {
  LATER_PHASE_NOTE,
  runtimeModeOptions,
  runtimeModePresentation,
} from "@cairn/client-logic/RuntimeMode";
import type { ThinkingLevel } from "@cairn/protocol/Models";
import { Effect, Option, Queue, Stream } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Child } from "../ui/Child.ts";
import { Check } from "../ui/Phosphor.ts";
import { canPickRuntimeMode, runtimeModeOf } from "./Drafts.ts";
import { icon } from "./Icon.ts";
import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { resolvedThinking, thinkingLabel, thinkingLevels } from "./Models.ts";
import { MENU_ITEM_CLASS } from "./PopoverClasses.ts";

const parseWidth = (value: string): number => {
  const parsed = Number(value.replace(/px$/u, ""));

  return Number.isFinite(parsed) ? parsed : 0;
};

const outerWidth = (element: Element): number => {
  const { width } = element.getBoundingClientRect();

  if (width === 0) {
    return 0;
  }

  const style = getComputedStyle(element);

  return (
    width +
    parseWidth(style.marginInlineStart) +
    parseWidth(style.marginInlineEnd)
  );
};

const blockWidths = (block: Element) => {
  let natural = outerWidth(block);
  let iconOnly = natural;

  for (const label of block.querySelectorAll<HTMLElement>(
    "[data-composer-control-label]"
  )) {
    const inFlow = getComputedStyle(label).position !== "absolute";

    const gap = label.parentElement
      ? parseWidth(getComputedStyle(label.parentElement).columnGap)
      : 0;

    const rendered = inFlow ? label.getBoundingClientRect().width : 0;

    natural += label.scrollWidth - rendered + (inFlow ? 0 : gap);
    iconOnly -= rendered + (inFlow ? gap : 0);
  }

  return { natural, iconOnly: Math.min(natural, iconOnly) };
};

const measure = (
  footer: Element
): Option.Option<{
  width: number;
  hostWidth: number;
  measurement: ControlsMeasurement;
}> => {
  const controls = footer.querySelector<HTMLElement>(
    "[data-chat-composer-controls]"
  );

  const picker = footer.querySelector<HTMLElement>(
    "[data-chat-provider-model-picker]"
  );

  const shell = footer.closest("[data-slot=composer-shell]");

  if (controls === null || picker === null) {
    return Option.none();
  }

  const controlsStyle = getComputedStyle(controls);
  const pickerStyle = getComputedStyle(picker);

  const label = picker.querySelector<HTMLElement>(
    "[data-chat-provider-model-picker-label]"
  );

  const hiddenLabel =
    label === null ? 0 : Math.max(0, label.scrollWidth - label.clientWidth);

  const margins =
    parseWidth(pickerStyle.marginInlineStart) +
    parseWidth(pickerStyle.marginInlineEnd);

  const blocks = [...controls.querySelectorAll("[data-resting-block]")].map(
    blockWidths
  );

  const overflow = controls.querySelector("[data-resting-controls-overflow]");

  return Option.some({
    width: (shell ?? footer).getBoundingClientRect().width,
    hostWidth:
      controls.clientWidth -
      parseWidth(controlsStyle.paddingInlineStart) -
      parseWidth(controlsStyle.paddingInlineEnd),
    measurement: {
      gap: parseWidth(controlsStyle.columnGap),
      naturalFixedWidth:
        picker.getBoundingClientRect().width + hiddenLabel + margins,
      minimumFixedWidth: parseWidth(pickerStyle.minWidth) + margins,
      blockWidths: blocks.map(({ natural }) => natural),
      iconOnlyBlockWidths: Option.some(blocks.map(({ iconOnly }) => iconOnly)),
      overflowWidth:
        overflow === null
          ? 0
          : outerWidth(overflow.firstElementChild ?? overflow),
    },
  });
};

const OBSERVED =
  "[data-chat-composer-controls], [data-resting-block], [data-composer-control-label], [data-chat-provider-model-picker-label]";

export const MeasureFooter = Mount.makeStream(
  "MeasureFooter",
  {},
  (element: HTMLElement) =>
    Stream.callback<typeof Message.cases.MeasuredFooter.Type>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let last = "";

          const report = () => {
            Option.map(measure(element), (measured) => {
              const key = JSON.stringify(measured);

              if (key !== last) {
                last = key;
                Queue.offerUnsafe(queue, Message.MeasuredFooter(measured));
              }
            });
          };

          const resize = new ResizeObserver(report);

          const observeAll = () => {
            resize.disconnect();
            resize.observe(element);
            Option.map(
              Option.fromNullishOr(
                element.closest("[data-slot=composer-shell]")
              ),
              (shell) => {
                resize.observe(shell);
              }
            );

            for (const target of element.querySelectorAll(OBSERVED)) {
              resize.observe(target);
            }

            report();
          };

          const mutations = new MutationObserver(observeAll);

          mutations.observe(element, {
            childList: true,
            subtree: true,
            characterData: true,
          });
          observeAll();

          return { resize, mutations };
        }),
        ({ mutations, resize }) =>
          Effect.sync(() => {
            mutations.disconnect();
            resize.disconnect();
          })
      ).pipe(Effect.flatMap(() => Effect.never))
    )
);

const footerBlocks = (model: Model): ReadonlyArray<"traits" | "mode"> =>
  thinkingLevels(model).length > 0 ? ["traits", "mode"] : ["mode"];

const checkSlot = (h: Html.H<Message>, checked: boolean) =>
  checked
    ? icon(h, Check, "check", "ms-auto size-4")
    : h.span.class("ms-auto size-4");

const menuItem = (
  h: Html.H<Message>,
  key: string,
  checked: boolean,
  onClick: Message,
  label: ReadonlyArray<Child<Message>>
) =>
  h.button
    .key(key)
    .attrs({
      type: "button",
      role: "menuitemradio",
      "aria-checked": checked ? "true" : "false",
      "data-value": key,
    })
    .class(`${MENU_ITEM_CLASS} w-full text-left`)
    .on("click", () => onClick)
    .children(
      h.span.class("flex min-w-0 flex-1 flex-col").children(...label),
      checkSlot(h, checked)
    );

const groupHeading = (h: Html.H<Message>, text: string) =>
  h.div.class("px-2 py-1.5 font-medium text-ink-2 text-xs").children(text);

export const thinkingItems = (
  model: Model,
  h: Html.H<Message>
): ReadonlyArray<Child<Message>> => {
  const current = resolvedThinking(model);

  return thinkingLevels(model).map((level: ThinkingLevel) =>
    menuItem(
      h,
      level,
      Option.contains(current, level),
      Message.PickedThinking({ level }),
      [thinkingLabel(level)]
    )
  );
};

export const modeItems = (
  model: Model,
  h: Html.H<Message>
): ReadonlyArray<Child<Message>> => {
  const current = runtimeModeOf(model);
  const editable = canPickRuntimeMode(model);

  return runtimeModeOptions.map((mode) => {
    const presentation = runtimeModePresentation[mode];

    return menuItem(
      h,
      mode,
      current === mode,
      editable ? Message.PickedRuntimeMode({ mode }) : Message.ClosedPopover(),
      [
        h.span.class("font-medium").children(presentation.label),
        h.span
          .class("text-ink-2 text-xs")
          .children(
            presentation.isEnforced
              ? presentation.description
              : `${presentation.description} ${LATER_PHASE_NOTE}.`
          ),
      ]
    );
  });
};

export const overflowItems = (
  model: Model,
  h: Html.H<Message>
): ReadonlyArray<Child<Message>> => {
  const blocks = footerBlocks(model);
  const hidden = blocks.slice(blocks.length - model.footer.layout.hiddenCount);

  return hidden.flatMap((name) =>
    name === "traits"
      ? [groupHeading(h, "Thinking"), ...thinkingItems(model, h)]
      : [groupHeading(h, "Mode"), ...modeItems(model, h)]
  );
};
