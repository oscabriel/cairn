import "./tokens.css";
import { Effect, Layer, Schema, Scope } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { BrowserHost } from "effect/ui/html";

import { App } from "./App.ts";
import { appServices } from "./AppServices.ts";
import { BrainCatalog } from "./domain/BrainCatalog.ts";
import { ClientSettings } from "./domain/ClientSettings.ts";
import { DraftStore } from "./domain/DraftStore.ts";
import { Navigation } from "./domain/Navigation.ts";
import {
  listenForOpenRequests,
  openRequested,
  PushRegistrar,
} from "./domain/PushRegistrar.ts";
import { parseRoute } from "./domain/Route.ts";
import { BrainHttp } from "./queries/BrainHttp.ts";
import { layerBrowserDeviceKeys } from "./queries/DeviceKeys.ts";

class MountPointMissing extends Schema.TaggedError<MountPointMissing>()(
  "MountPointMissing",
  { selector: Schema.String }
) {}

const openRequests = Effect.runSync(
  Scope.provide(listenForOpenRequests(), Scope.makeUnsafe())
);

const MOUNT_SELECTOR = "#app";

const platform = Layer.mergeAll(
  BrainCatalog.layer,
  ClientSettings.layer,
  DraftStore.layer,
  BrainHttp.layer.pipe(Layer.provide(layerBrowserDeviceKeys)),
  Navigation.layerBrowser,
  PushRegistrar.layerBrowser,
  SecureRandom.layerWebCrypto,
  FetchHttpClient.layer
);

const ServiceWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const registrar = yield* PushRegistrar;
    const navigation = yield* Navigation;

    yield* registrar.register.pipe(
      Effect.catchTag("PushUnavailable", (unavailable) =>
        Effect.logDebug(
          `the service worker is not registered (${unavailable.reason})`
        )
      ),
      Effect.forkScoped
    );
    yield* openRequested(openRequests).pipe(Effect.forkScoped);
    yield* registrar
      .answerShownThread(Effect.map(navigation.current, parseRoute))
      .pipe(Effect.forkScoped);
  })
);

const Mounted = Layer.unwrap(
  Effect.gen(function* () {
    const container = document.querySelector(MOUNT_SELECTOR);

    if (container === null) {
      return yield* new MountPointMissing({ selector: MOUNT_SELECTOR });
    }

    return BrowserHost.mount(App, {}, container);
  })
);

const Main = Layer.mergeAll(Mounted, ServiceWorker).pipe(
  Layer.provide(appServices),
  Layer.provide(platform)
);

Effect.runFork(Layer.launch(Main));
