import { BrowserKeyValueStore } from "@effect/platform-browser";
import { Effect, Layer } from "effect";
import { Renderer, Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";

import { CairnConnection } from "./connection/Connection.ts";
import { readOutbox } from "./connection/Outbox.ts";
import { openEarlySocket } from "./load/EarlySocket.ts";
import { markInteractive } from "./load/LoadMark.ts";
import { AppRoute } from "./Route.ts";
import { readBootData } from "./shell/ShellStore.ts";
import { AppComponent } from "./View.ts";

openEarlySocket();

const props = Effect.gen(function* () {
  const { route } = yield* Router.props(AppRoute);
  const boot = yield* readBootData;
  const outbox = yield* readOutbox;

  return {
    route,
    flags: {
      boot,
      outbox: outbox.value,
      outboxRead: outbox.read,
      outboxUnread: outbox.tell,
    },
  };
});

const SLOW_VIEW_PREFIX = "[effect/ui] Slow view:";

const SLOW_FLUSH_PREFIX = "[effect/ui] Slow flush:";

const slowViews = import.meta.env.DEV
  ? Renderer.slowPhases({
      view: "16 millis",
      flush: "16 millis",
      onSlow: (slow) => {
        if (slow.phase === "view") {
          console.warn(
            `${SLOW_VIEW_PREFIX} ${slow.duration.toFixed(1)}ms in ${slow.component} at ${slow.path}`
          );
        } else if (slow.phase === "flush") {
          console.warn(`${SLOW_FLUSH_PREFIX} ${slow.duration.toFixed(1)}ms`);
        }
      },
    })
  : Layer.empty;

const container = document.querySelector("#app");

if (container === null) {
  throw new Error("index.html has no #app element to mount the app in.");
}

const app = BrowserHost.mount(AppComponent, props, container).pipe(
  Layer.provide(
    Layer.mergeAll(
      BrowserRouter.layer({ routes: AppRoute }),
      BrowserKeyValueStore.layerLocalStorage,
      CairnConnection.layer,
      slowViews
    )
  )
);

Effect.runFork(Layer.launch(app));

Effect.runFork(markInteractive);
