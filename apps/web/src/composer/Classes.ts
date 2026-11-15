// The composer's class strings (plan look track L7), in Paper and ink as Ink drew it (the user,
// 2026-11-14; ~/Developer/agent-artifacts/cairn/v2/look/overhaul/?v=3): one box with a hairline,
// holding a prompt line and a status line. The prompt line is a terminal's: a mark, what is typed,
// then the paperclip and the send button in the ink. The status line under its hairline says what
// the next message runs on and where, in the code face and lower case: the model with its
// provider's mark and the mode (both still menus), then the checkout and the branch. Colour is left
// to status icons, so nothing here names a hue.
//
// Every control is at least `--hit-target` each way on a coarse pointer, its ring is the
// `--stroke-focus` outline on keyboard focus only, and nothing that takes focus casts a shadow at
// rest (the look rules read a resting shadow as a ring that never goes away). Its utilities are
// built by styles.css with the rest of the client.

import {
  DISABLED,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";

/** The docked composer's lane under the transcript, inset like the transcript's rows. */
export const LANE_CLASS =
  "chat-composer-lane relative z-20 w-full shrink-0 px-(--space-2) pt-(--space-2) pb-[calc(env(safe-area-inset-bottom)+var(--space-3))] sm:px-(--space-5) sm:pb-[calc(env(safe-area-inset-bottom)+var(--space-4))]";

/** The composer's lane at the scratch overlay's foot, inset like the overlay's transcript. */
export const SCRATCH_LANE_CLASS =
  "relative z-10 w-full shrink-0 px-(--space-3) pt-(--space-2) pb-(--space-3) max-md:px-(--space-2) max-md:pb-(--space-2)";

/**
 * The stack the box and its drawers sit in, one lane wide. Where the chat column has room for the
 * transcript's time gutter (`timeline/RowView.ts`), the box starts where the rows do, after it.
 */
export const STACK_CLASS =
  "group/composer-stack relative z-10 mx-auto w-full max-w-(--chat-content-max-width) @4xl/chat:ps-18";

/** The box's wrapper. Nothing is raised in Paper and ink, so it draws nothing of its own. */
export const SHELL_CLASS =
  "relative isolate mx-auto w-full max-w-(--chat-content-max-width) rounded-(--radius-large)";

/**
 * The box: one hairline, the large radius, the prompt line over the status line. It is the prompt's
 * field shell, so it shows the focus ring while the prompt has keyboard focus (the prompt itself
 * draws none).
 */
export const BOX_CLASS = classNames(
  "group/composer-box relative grid rounded-(--radius-large) border border-stroke-2 bg-surface-raised text-ink-1",
  "has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-solid has-[textarea:focus-visible]:outline-offset-1 has-[textarea:focus-visible]:outline-stroke-focus",
  "in-data-[thread-context-over]:bg-select-2"
);

/** The body around the attachment tray and the prompt line. */
export const BODY_CLASS =
  "relative py-(--space-2) ps-(--space-3) pe-(--space-2) pointer-coarse:py-(--space-1) pointer-coarse:pe-(--space-1)";

/**
 * The prompt line: the mark, the prompt, then the actions, which stay at its foot as the prompt
 * grows. `--prompt-row` is one line's height: a control's size, so a finger's on a coarse pointer.
 */
export const PROMPT_ROW_CLASS =
  "flex min-w-0 items-end gap-(--space-1) [--prompt-row:2rem] pointer-coarse:[--prompt-row:var(--hit-target)]";

/** The prompt's mark: a terminal's, quiet until the prompt has focus, level with the first line. */
export const PROMPT_MARK_CLASS = classNames(
  "flex h-(--prompt-row) w-4 shrink-0 select-none items-center self-start font-(family-name:--font-code) font-(--weight-medium) text-ink-3 group-has-[textarea:focus]/composer-box:text-ink-1",
  FEEDBACK_MOTION
);

/** The prompt's room in its line: one line is centred on the actions beside it. */
export const PROMPT_FIELD_CLASS =
  "relative flex min-h-(--prompt-row) min-w-0 flex-1 flex-col justify-center";

/**
 * The status line under the prompt line's hairline: the controls on the left, the context on the
 * right, in the code face and lower case.
 */
export const FOOTER_CLASS = classNames(
  "flex min-h-8 min-w-0 flex-nowrap items-center gap-(--space-2) border-stroke-1 border-t py-(--space-0-5) ps-(--space-1-5) pe-(--space-2) font-(family-name:--font-code) text-ink-3",
  TYPE.small
);

/** The left cluster: model, thinking and mode, and the overflow button (measured, `Footer.ts`). */
export const CONTROLS_CLASS =
  "relative -m-1 flex min-w-0 flex-1 items-center gap-(--space-1) overflow-x-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/** One foldable block (thinking, mode). */
export const BLOCK_CLASS = "flex w-max min-w-max shrink-0 items-center";

/**
 * A tag in the status line (the model, the mode): words with their glyph and a caret, no fill at
 * rest. A button does not inherit the line's lower case, so the tag asks for it.
 */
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

/** A tag's caret: it opens a menu. */
export const PILL_CARET_CLASS = "size-3! text-ink-3";

/** The prompt line's actions: the paperclip and send. */
export const ACTIONS_CLASS =
  "flex shrink-0 flex-nowrap items-center justify-end gap-(--space-1)";

/**
 * The paperclip: a label around the file input, which covers it unseen, so a tap opens the picker
 * and the input itself is the size a finger hits. The label is the input's field shell, so the
 * ring shows on it while the input has keyboard focus.
 */
export const ATTACH_CLASS = classNames(
  "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-(--radius-small) text-ink-2 hover:bg-select-1 hover:text-ink-1 [&_svg]:size-4",
  "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-solid has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-stroke-focus",
  "pointer-coarse:size-(--hit-target)",
  FEEDBACK_MOTION
);

/** The file input over the paperclip: its whole box, invisible. */
export const ATTACH_INPUT_CLASS =
  "absolute inset-0 size-full cursor-pointer opacity-0 outline-none";

/**
 * The send button, and Stop while a run works: the accent fill, which is the main ink. With
 * nothing to send it rests as a pressed square with a quiet glyph.
 */
export const ROUND_ACTION_CLASS = classNames(
  "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-(--radius-small) bg-accent-fill text-accent-ink not-disabled:hover:bg-accent-fill/90 [&_svg]:pointer-events-none",
  "disabled:cursor-not-allowed disabled:bg-select-3 disabled:text-ink-3",
  "pointer-coarse:size-(--hit-target)",
  FOCUS_RING,
  FEEDBACK_MOTION
);

/** A drawer attached above the box (the queue). */
export const DRAWER_CLASS =
  "mx-(--space-3) -mb-px flex flex-col rounded-t-(--radius-medium) border border-b-0 border-stroke-2 bg-surface-sunken pb-(--space-1)";

/** A quiet text button inside a drawer (Clear queue). */
export const TEXT_BUTTON_CLASS = classNames(
  "inline-flex cursor-pointer items-center rounded-(--radius-small) px-(--space-1-5) text-ink-2 hover:text-ink-1",
  TYPE.small,
  "pointer-coarse:min-h-(--hit-target)",
  FOCUS_RING
);

/** A small square icon button inside a drawer (cancel a queued message). */
export const SMALL_ICON_BUTTON_CLASS = classNames(
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-3 hover:bg-select-2 hover:text-ink-1 [&_svg]:size-3.5",
  HIT_TARGET,
  FOCUS_RING
);

/** The context at the status line's end: where a draft runs, and its base branch. */
export const CONTEXT_STRIP_CLASS =
  "flex min-w-0 shrink-0 items-center gap-(--space-1)";

/** A context control: quiet words with their glyph, lower case like the line they sit in. */
export const CONTEXT_CONTROL_CLASS = classNames(
  "relative inline-flex h-7 min-w-0 cursor-pointer items-center gap-(--space-1-5) whitespace-nowrap rounded-(--radius-small) px-(--space-1-5) text-ink-3 lowercase hover:bg-select-2 hover:text-ink-2 aria-expanded:bg-select-2 disabled:cursor-default disabled:hover:bg-transparent [&_svg]:size-3.5 [&_svg]:shrink-0",
  TYPE.small,
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

/** A started thread's fact in the line: the control's words and glyph, not a control. */
export const CONTEXT_FACT_CLASS = classNames(
  "inline-flex h-7 min-w-0 items-center gap-(--space-1-5) whitespace-nowrap px-(--space-1-5) text-ink-3 lowercase max-sm:data-[composer-context-fact=workspace]:hidden [&_svg]:size-3.5 [&_svg]:shrink-0",
  TYPE.small
);
