// The PWA's entry: one effect/ui app over the protocol at /ws (`View.ts`). Its props are read before
// the first update: the route the Router opened at, the shell the server inlined as boot data, and
// the outbox saved on this device. The socket is opened before anything else loads
// (`openEarlySocket`), and the page marks itself interactive once the app's first frame is drawn.
// A dev build logs every view that takes over a frame (`SLOW_VIEW_PREFIX`), which the typing judge
// counts while it types.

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

/** The root's props: the route, the boot shell and the saved outbox. */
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

/** How a slow phase's log line starts; `judges/typing.ts` reads the lines that start so. */
const SLOW_VIEW_PREFIX = "[effect/ui] Slow view:";

const SLOW_FLUSH_PREFIX = "[effect/ui] Slow flush:";

/** In a dev build, a log line for each view or flush over a frame's 16 ms. */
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
