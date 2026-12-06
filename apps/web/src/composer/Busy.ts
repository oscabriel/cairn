import { Clock, Effect } from "effect";

const MAX_BUSY_MS = 100;

export const busyMsFromSearch = (search: string): number => {
  const requested = Number(new URLSearchParams(search).get("busy") ?? 0);

  return Number.isFinite(requested)
    ? Math.max(0, Math.min(MAX_BUSY_MS, Math.floor(requested)))
    : 0;
};

export const burnBusyBudget = (): void => {
  const ms = busyMsFromSearch(globalThis.location.search);

  if (ms === 0) {
    return;
  }

  Effect.runSync(
    Effect.gen(function* () {
      const until = (yield* Clock.currentTimeMillis) + ms;

      while ((yield* Clock.currentTimeMillis) < until) {
        yield* Effect.void;
      }
    })
  );
};
