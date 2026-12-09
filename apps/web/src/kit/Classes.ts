export type TypeStep = "micro" | "small" | "ui" | "body" | "title" | "display";

export const TYPE: Readonly<Record<TypeStep, string>> = {
  micro: "text-(length:--text-micro) leading-(--text-micro-leading)",
  small: "text-(length:--text-small) leading-(--text-small-leading)",
  ui: "text-(length:--text-ui) leading-(--text-ui-leading)",
  body: "text-(length:--text-body) leading-(--text-body-leading)",
  title: "text-(length:--text-title) leading-(--text-title-leading)",
  display: "text-(length:--text-display) leading-(--text-display-leading)",
};

export const TOUCH_INPUT_TEXT = "max-sm:text-[16px] pointer-coarse:text-[16px]";

export const FONT_UI = "font-(family-name:--font-ui)";

export const MEASURED = "font-(family-name:--font-code) tabular-nums";

export const WEIGHT_MEDIUM = "font-(--weight-medium)";

export const WEIGHT_STRONG = "font-(--weight-strong)";

export const FOCUS_RING =
  "outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-stroke-focus data-focus:outline-2 data-focus:outline-solid data-focus:outline-offset-2 data-focus:outline-stroke-focus";

export const FOCUS_RING_INSET =
  "outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-stroke-focus data-focus:outline-2 data-focus:outline-solid data-focus:-outline-offset-2 data-focus:outline-stroke-focus";

export const FOCUS_WITHIN_RING =
  "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-stroke-focus data-focus:outline-2 data-focus:outline-solid data-focus:outline-offset-1 data-focus:outline-stroke-focus";

export const HIT_TARGET =
  "pointer-coarse:min-h-(--hit-target) pointer-coarse:min-w-(--hit-target)";

export const HIT_HEIGHT = "pointer-coarse:min-h-(--hit-target)";

export const FEEDBACK_MOTION =
  "transition-[background-color,color,border-color,opacity,transform] duration-(--duration-feedback) ease-(--ease-motion)";

export const PRESS_FEEDBACK =
  "active:not-disabled:not-aria-disabled:scale-[0.97]";

export const DISABLED =
  "aria-disabled:cursor-not-allowed aria-disabled:opacity-45 disabled:cursor-not-allowed disabled:opacity-45";

export type ClassPart = string | false;

export const classNames = (...parts: ReadonlyArray<ClassPart>): string =>
  parts
    .filter((part): part is string => part !== false && part !== "")
    .join(" ");
