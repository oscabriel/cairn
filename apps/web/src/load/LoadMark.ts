import { Duration, Effect, Schema } from "effect";

import { openedEarly } from "./EarlySocket.ts";

export const INTERACTIVE_MARK = "cairn:interactive";

export const LOAD_REPORT_PATH = "/api/load-report";

export const READY_SELECTOR = [
  '[data-testid="shell-project-thread"]',
  '[data-testid="shell-no-project-thread"]',
  '[data-testid="shell-no-projects"]',
].join(", ");

const GIVE_UP_AFTER = Duration.seconds(30);

export interface LoadReportBody {
  readonly interactiveMs: number;
  readonly requestsBeforeInteractive: number;
  readonly standalone: boolean;
}

const nextFrame = Effect.callback<number>((resume) => {
  const handle = requestAnimationFrame((time) => {
    resume(Effect.succeed(time));
  });

  return Effect.sync(() => {
    cancelAnimationFrame(handle);
  });
});

const isReady = () => document.querySelector(READY_SELECTOR) !== null;

export const requestsBefore = (
  resourceStarts: ReadonlyArray<number>,
  at: number,
  socketOpened: boolean
): number =>
  1 +
  resourceStarts.filter((start) => start <= at).length +
  (socketOpened ? 1 : 0);

const isStandalone = () =>
  ("standalone" in navigator && navigator.standalone === true) ||
  matchMedia("(display-mode: standalone)").matches;

class LoadReportNotSent extends Schema.TaggedError<LoadReportNotSent>()(
  "LoadReportNotSent",
  { cause: Schema.Defect() }
) {}

const post = (body: LoadReportBody) =>
  Effect.tryPromise({
    try: async () =>
      await fetch(LOAD_REPORT_PATH, {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    catch: (cause) => new LoadReportNotSent({ cause }),
  }).pipe(Effect.ignore);

export const markInteractive = Effect.gen(function* () {
  yield* nextFrame.pipe(Effect.repeat({ until: isReady }));

  yield* nextFrame;

  const mark = yield* Effect.sync(() => performance.mark(INTERACTIVE_MARK));

  const starts = yield* Effect.sync(() =>
    performance.getEntriesByType("resource").map((entry) => entry.startTime)
  );

  yield* post({
    interactiveMs: mark.startTime,
    requestsBeforeInteractive: requestsBefore(
      starts,
      mark.startTime,
      openedEarly()
    ),
    standalone: isStandalone(),
  });
}).pipe(Effect.timeoutOption(GIVE_UP_AFTER), Effect.asVoid);
