import { Effect, Layer, Stream } from "effect";

import { ExecutorLink } from "../executor/ExecutorLink.ts";
import { Notifier } from "./Notifier.ts";

export const ExecutorSignInPush = Layer.effectDiscard(
  Effect.gen(function* () {
    const link = yield* ExecutorLink;
    const notifier = yield* Notifier;

    yield* link.statusChanges.pipe(
      Stream.map((status) => status.state),
      Stream.changes,
      Stream.runForEach((state) => {
        if (state === "needs-sign-in") {
          return notifier.executorNeedsSignIn;
        }

        return state === "connected" ? notifier.executorSignedIn : Effect.void;
      }),
      Effect.forkScoped
    );
  })
);
