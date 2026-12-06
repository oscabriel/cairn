import type { Html } from "effect/ui/html";

export const DIFF_PANEL_ENABLED = false;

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
