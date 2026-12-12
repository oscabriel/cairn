import { Option, Schema } from "effect";

import type { PageOutcome } from "../../queries/TranscriptPaging.ts";

export const PREFETCH_VIEWPORTS = 1.25;

export const MIN_PREFETCH_PX = 700;

export const MAX_PREFETCH_VIEWPORTS = 3;

export const MAX_PREFETCH_PX = 2400;

export const LOOKAHEAD_SECONDS = 0.6;

export const SCROLL_REPORTS_PER_SECOND = 60;

export const MAX_TRACKED_SPEED = 8000;

export const MAX_AUTO_PAGES = 4;

export const CONTINUE_TOP_VIEWPORTS = 0.75;

export const CONTINUE_MIN_TOP_PX = 500;

const MOVED_PX = 1;

export const HistoryPhase = Schema.Literals([
  "idle",
  "loading",
  "settling",
  "paused",
]);

export type HistoryPhase = typeof HistoryPhase.Type;

export const HistoryLoad = Schema.Struct({
  phase: HistoryPhase,
  autoPages: Schema.Finite,
  lastTop: Schema.Option(Schema.Finite),
  upwardSpeed: Schema.Finite,
});

export type HistoryLoad = typeof HistoryLoad.Type;

export const historyLoadInit: HistoryLoad = {
  phase: "idle",
  autoPages: 0,
  lastTop: Option.none(),
  upwardSpeed: 0,
};

export interface ScrollReport {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly byUser: boolean;
}

export interface HistoryStep {
  readonly load: HistoryLoad;
  readonly requestPage: boolean;
}

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

export const prefetchDistance = (
  viewportHeight: number,
  upwardSpeed: number
): number => {
  const base = Math.max(viewportHeight * PREFETCH_VIEWPORTS, MIN_PREFETCH_PX);
  const most = Math.max(
    viewportHeight * MAX_PREFETCH_VIEWPORTS,
    MAX_PREFETCH_PX
  );

  return Math.min(
    most,
    base + clamp(upwardSpeed, 0, MAX_TRACKED_SPEED) * LOOKAHEAD_SECONDS
  );
};

const stay = (load: HistoryLoad): HistoryStep => ({ load, requestPage: false });

const requested = (load: HistoryLoad, autoPages: number): HistoryStep => ({
  load: { ...load, phase: "loading", autoPages },
  requestPage: true,
});

const continued = (
  load: HistoryLoad,
  scrollTop: number,
  viewportHeight: number,
  canLoad: boolean
): HistoryStep => {
  const reach = Math.max(
    viewportHeight * CONTINUE_TOP_VIEWPORTS,
    CONTINUE_MIN_TOP_PX
  );

  return canLoad && load.autoPages < MAX_AUTO_PAGES && scrollTop <= reach
    ? requested(load, load.autoPages + 1)
    : stay({ ...load, phase: "idle", autoPages: 0 });
};

export const scrolledHistory = (
  load: HistoryLoad,
  report: ScrollReport,
  canLoad: boolean
): HistoryStep => {
  if (!report.byUser) {
    const still = {
      ...load,
      lastTop: Option.some(report.scrollTop),
      upwardSpeed: 0,
    };

    return load.phase === "settling"
      ? continued(still, report.scrollTop, report.viewportHeight, canLoad)
      : stay(still);
  }

  const moved = Option.match(load.lastTop, {
    onNone: () => 0,
    onSome: (top) => top - report.scrollTop,
  });
  const instant = clamp(
    moved * SCROLL_REPORTS_PER_SECOND,
    -MAX_TRACKED_SPEED,
    MAX_TRACKED_SPEED
  );
  const sampled: HistoryLoad = {
    ...load,
    lastTop: Option.some(report.scrollTop),
    upwardSpeed: load.upwardSpeed * 0.6 + instant * 0.4,
  };

  if (load.phase === "settling") {
    return stay(
      moved < -MOVED_PX ? { ...sampled, phase: "idle", autoPages: 0 } : sampled
    );
  }

  if (load.phase !== "idle" || moved <= MOVED_PX || !canLoad) {
    return stay(sampled);
  }

  return report.scrollTop <=
    prefetchDistance(report.viewportHeight, sampled.upwardSpeed)
    ? requested(sampled, 1)
    : stay(sampled);
};

export const settledHistory = (
  load: HistoryLoad,
  scrollTop: number,
  viewportHeight: number,
  canLoad: boolean
): HistoryStep =>
  load.phase === "settling"
    ? continued(load, scrollTop, viewportHeight, canLoad)
    : stay(load);

export const loadedHistory = (
  load: HistoryLoad,
  outcome: PageOutcome
): HistoryLoad => {
  if (outcome === "failed") {
    return { ...load, phase: "paused", autoPages: 0 };
  }

  return outcome === "loaded" && load.autoPages > 0
    ? { ...load, phase: "settling" }
    : { ...load, phase: "idle", autoPages: 0 };
};

export const askedHistory = (load: HistoryLoad): HistoryLoad => ({
  ...load,
  phase: "loading",
  autoPages: 0,
});
