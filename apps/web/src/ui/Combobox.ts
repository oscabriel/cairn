export const COMBOBOX_POPUP_CLASS =
  "relative flex max-h-full min-w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) rounded-(--radius-medium) border border-stroke-2 bg-surface-overlay text-ink-1 shadow-(--elevation-3) transition-[scale,opacity]";

export const COMBOBOX_LIST_CLASS =
  "flex min-w-0 max-h-[min(var(--available-height),23rem)] flex-1 flex-col overflow-hidden text-ink-1";

export const COMBOBOX_ITEM_CLASS =
  "flex min-h-8 in-data-[side=none]:min-w-[calc(var(--anchor-width)+1.25rem)] cursor-pointer items-center rounded-sm px-2 py-1 text-base outline-none not-data-disabled:hover:bg-select-2 data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-selected:bg-select-3 data-selected:text-ink-1 data-highlighted:bg-select-2 data-active:bg-select-2 data-highlighted:text-ink-1 data-active:text-ink-1 [&[data-highlighted][data-selected]]:bg-select-2 [&[data-highlighted][data-selected]]:text-ink-1 data-disabled:opacity-64 sm:min-h-7 sm:text-sm [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0";

export const COMBOBOX_SEARCH_WRAPPER_CLASS =
  "relative -translate-y-px border-b border-stroke-1 pb-1.5 transition-colors focus-within:border-stroke-focus [&_input]:h-6.5 [&_input]:ps-5 [&_input]:font-sans [&_input]:leading-6.5";

export const comboboxClassNames = {
  itemsClassName: COMBOBOX_POPUP_CLASS,
  itemsScrollClassName: COMBOBOX_LIST_CLASS,
  inputWrapperClassName: COMBOBOX_SEARCH_WRAPPER_CLASS,
  inputClassName:
    "w-full bg-transparent text-sm outline-none placeholder:text-ink-3",
} as const;
