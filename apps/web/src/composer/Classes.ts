import {
  DISABLED,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";

export const LANE_CLASS =
  "chat-composer-lane relative z-20 w-full shrink-0 px-(--space-2) pt-(--space-2) pb-[calc(env(safe-area-inset-bottom)+var(--space-3))] sm:px-(--space-5) sm:pb-[calc(env(safe-area-inset-bottom)+var(--space-4))]";

export const SCRATCH_LANE_CLASS =
  "relative z-10 w-full shrink-0 px-(--space-3) pt-(--space-2) pb-(--space-3) max-md:px-(--space-2) max-md:pb-(--space-2)";

export const STACK_CLASS =
  "group/composer-stack relative z-10 mx-auto w-full max-w-(--chat-content-max-width) @4xl/chat:ps-18";

export const SHELL_CLASS =
  "relative isolate mx-auto w-full max-w-(--chat-content-max-width) rounded-(--radius-large)";

export const BOX_CLASS = classNames(
  "group/composer-box relative grid rounded-(--radius-large) border border-stroke-2 bg-surface-raised text-ink-1",
  "has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-solid has-[textarea:focus-visible]:outline-offset-1 has-[textarea:focus-visible]:outline-stroke-focus",
  "in-data-[thread-context-over]:bg-select-2"
);

export const BODY_CLASS =
  "relative py-(--space-2) ps-(--space-3) pe-(--space-2) pointer-coarse:py-(--space-1) pointer-coarse:pe-(--space-1)";

export const PROMPT_ROW_CLASS =
  "flex min-w-0 items-end gap-(--space-1) [--prompt-row:2rem] pointer-coarse:[--prompt-row:var(--hit-target)]";

export const PROMPT_MARK_CLASS = classNames(
  "flex h-(--prompt-row) w-4 shrink-0 select-none items-center self-start font-(family-name:--font-code) font-(--weight-medium) text-ink-3 group-has-[textarea:focus]/composer-box:text-ink-1",
  FEEDBACK_MOTION
);

export const PROMPT_FIELD_CLASS =
  "relative flex min-h-(--prompt-row) min-w-0 flex-1 flex-col justify-center";

export const FOOTER_CLASS = classNames(
  "flex min-h-8 min-w-0 flex-nowrap items-center gap-(--space-2) border-stroke-1 border-t py-(--space-0-5) ps-(--space-1-5) pe-(--space-2) font-(family-name:--font-code) text-ink-3",
  TYPE.small
);

export const CONTROLS_CLASS =
  "relative -m-1 flex min-w-0 flex-1 items-center gap-(--space-1) overflow-x-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

export const BLOCK_CLASS = "flex w-max min-w-max shrink-0 items-center";

export const PILL_CLASS = classNames(
  "relative inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-(--space-1-5) whitespace-nowrap rounded-(--radius-small) px-(--space-2) text-ink-2 lowercase",
  "hover:bg-select-2 hover:text-ink-1 aria-expanded:bg-select-2 aria-expanded:text-ink-1",
  "[&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0",
  TYPE.small,
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION,
  DISABLED
);

export const PILL_CARET_CLASS = "size-3! text-ink-3";

export const ACTIONS_CLASS =
  "flex shrink-0 flex-nowrap items-center justify-end gap-(--space-1)";

export const ATTACH_CLASS = classNames(
  "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-(--radius-small) text-ink-2 hover:bg-select-1 hover:text-ink-1 [&_svg]:size-4",
  "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-solid has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-stroke-focus",
  "pointer-coarse:size-(--hit-target)",
  FEEDBACK_MOTION
);

export const ATTACH_INPUT_CLASS =
  "absolute inset-0 size-full cursor-pointer opacity-0 outline-none";

export const ROUND_ACTION_CLASS = classNames(
  "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-(--radius-small) bg-accent-fill text-accent-ink not-disabled:hover:bg-accent-fill/90 [&_svg]:pointer-events-none",
  "disabled:cursor-not-allowed disabled:bg-select-3 disabled:text-ink-3",
  "pointer-coarse:size-(--hit-target)",
  FOCUS_RING,
  FEEDBACK_MOTION
);

export const DRAWER_CLASS =
  "mx-(--space-3) -mb-px flex flex-col rounded-t-(--radius-medium) border border-b-0 border-stroke-2 bg-surface-sunken pb-(--space-1)";

export const TEXT_BUTTON_CLASS = classNames(
  "inline-flex cursor-pointer items-center rounded-(--radius-small) px-(--space-1-5) text-ink-2 hover:text-ink-1",
  TYPE.small,
  "pointer-coarse:min-h-(--hit-target)",
  FOCUS_RING
);

export const SMALL_ICON_BUTTON_CLASS = classNames(
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-3 hover:bg-select-2 hover:text-ink-1 [&_svg]:size-3.5",
  HIT_TARGET,
  FOCUS_RING
);

export const CONTEXT_STRIP_CLASS =
  "flex min-w-0 shrink-0 items-center gap-(--space-1)";

export const CONTEXT_CONTROL_CLASS = classNames(
  "relative inline-flex h-7 min-w-0 cursor-pointer items-center gap-(--space-1-5) whitespace-nowrap rounded-(--radius-small) px-(--space-1-5) text-ink-3 lowercase hover:bg-select-2 hover:text-ink-2 aria-expanded:bg-select-2 disabled:cursor-default disabled:hover:bg-transparent [&_svg]:size-3.5 [&_svg]:shrink-0",
  TYPE.small,
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

export const CONTEXT_FACT_CLASS = classNames(
  "inline-flex h-7 min-w-0 items-center gap-(--space-1-5) whitespace-nowrap px-(--space-1-5) text-ink-3 lowercase max-sm:data-[composer-context-fact=workspace]:hidden [&_svg]:size-3.5 [&_svg]:shrink-0",
  TYPE.small
);
