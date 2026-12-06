// The diff panel, loaded on demand (plan D46: `diff` is its own chunk). The thread page holds the
// panel's opening (`DiffPanelState`); only `diff/View.ts`, the panel's component, and what it alone
// imports are fetched, the first time the panel opens. The `import()` below is the only reference
// to that module: a static import of it anywhere would pull it back into the entry chunk
// (`Budget.test.ts` checks it does not).

import { Component } from "effect/ui";

/** The diff panel's component, from its own chunk; the page shows `diffPanelPlaceholder` meanwhile. */
export const LazyDiffPanel = Component.lazy("DiffPanel", async () => {
  const loaded = await import("../../diff/View.ts");

  return loaded.DiffPanelComponent;
});

/** Starts loading the panel's chunk without opening it; settles once loaded or failed. */
export const preloadDiffPanel = async (): Promise<void> => {
  await LazyDiffPanel.preload();
};
