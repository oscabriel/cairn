import { Effect, Layer } from "effect";

import { EventReactors } from "./brain/EventReactors.ts";
import type { DeadLetterPush } from "./brain/EventReactors.ts";
import type { Reactor } from "./brain/Events.ts";
import type { CairnFeature } from "./brain/Feature.ts";
import { FEATURES } from "./Features.ts";
import { WorkflowPushes } from "./workflows/WorkflowPushes.ts";

export const reactorsOf = (
  features: ReadonlyArray<CairnFeature>
): ReadonlyArray<Reactor> => features.flatMap((feature) => feature.reactors);

const production = reactorsOf(FEATURES).map((reactor) =>
  Effect.succeed(reactor)
);

const deadLetterPush = WorkflowPushes.useSync(
  (outbox): DeadLetterPush =>
    (letter) =>
      outbox.sendDeadLetter({
        reactor: letter.reactor,
        eventId: letter.eventId,
        kind: letter.kind,
        error: letter.error,
      })
);

export const ReactorSet = {
  layer: EventReactors.fromSources(production, deadLetterPush).pipe(
    Layer.provide(WorkflowPushes.layer)
  ),
  withExtra: (extra: ReadonlyArray<Reactor>) =>
    EventReactors.fromSources(
      [...production, ...extra.map((reactor) => Effect.succeed(reactor))],
      deadLetterPush
    ).pipe(Layer.provide(WorkflowPushes.layer)),
};
