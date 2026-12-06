import { Component } from "effect/ui";

export const LazyDiffPanel = Component.lazy("DiffPanel", async () => {
  const loaded = await import("../../diff/View.ts");

  return loaded.DiffPanelComponent;
});

export const preloadDiffPanel = async (): Promise<void> => {
  await LazyDiffPanel.preload();
};
