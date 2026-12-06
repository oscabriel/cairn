import "../../tokens.css";
import "./catalogue.css";
import { Effect, Layer } from "effect";
import { KeyValueStore } from "effect/persistence";
import { BrowserHost } from "effect/ui/html";

import { attachmentsCommandLayers } from "../../attachments/Command.ts";
import { CairnConnection } from "../../connection/Connection.ts";
import { Catalogue } from "./Catalogue.ts";

const root = document.querySelector("#catalogue-root");

if (root instanceof HTMLElement) {
  BrowserHost.mount(Catalogue, { search: location.search }, root).pipe(
    Layer.provide(attachmentsCommandLayers),
    Layer.provide(
      Layer.mergeAll(
        CairnConnection.layerDisconnected,
        KeyValueStore.layerMemory
      )
    ),
    Layer.launch,
    Effect.runFork
  );
}
