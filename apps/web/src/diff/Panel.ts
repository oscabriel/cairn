// Whether the thread page's diff panel can open. It is off at every width (the user, 2026-10-30:
// the right-hand diff panel broke on the phone, with skeleton rows and clipped headers): the
// header's diff toggle is not drawn, the changed-files card opens no panel, and the thread page
// draws no panel even when its diff model says open. The panel's code stays; set this to true to
// bring every entry point back once the panel is fixed. It also holds the panel's placeholder, which
// the thread page draws while the panel's own chunk loads.

import type { Html } from "effect/ui/html";

export const DIFF_PANEL_ENABLED = false;

/**
 * What stands for the panel while its chunk (`View.ts`) loads, or says it could not load: the
 * thread page's fallback for the lazily loaded `DiffPanelComponent`.
 */
export const diffPanelPlaceholder = <Msg>(h: Html.H<Msg>, failed: boolean) =>
  h.div
    .attr("data-testid", "diff-panel-loading")
    .class(
      "fixed inset-y-0 right-0 z-40 flex w-full items-center justify-center border-l border-stroke-1 bg-surface-ground text-ink-2 text-sm shadow-lg md:w-[min(64rem,62vw)]"
    )
    .children(
      failed
        ? "The diff panel could not load. Reload the page to try again."
        : "Loading the diff..."
    );
