export const POPUP_CLASS =
  "relative flex h-(--popup-height,auto) w-(--popup-width,auto) origin-(--transform-origin) overflow-hidden rounded-(--radius-medium) border border-stroke-2 bg-surface-overlay text-ink-1 shadow-(--elevation-3) outline-none transition-[width,height,scale,opacity]";

export const MENU_ITEM_CLASS =
  "[&>svg]:-mx-0.5 flex min-h-8 cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1 text-base text-ink-1 outline-none data-disabled:pointer-events-none data-disabled:cursor-not-allowed hover:bg-select-2 data-active:bg-select-2 data-disabled:opacity-64 sm:min-h-7 sm:text-sm [&>svg:not([class*='opacity-'])]:opacity-80 [&>svg:not([class*='size-'])]:size-4.5 sm:[&>svg:not([class*='size-'])]:size-4 [&>svg:not([class*='text-'])]:text-ink-2 [&>svg]:pointer-events-none [&>svg]:shrink-0";
