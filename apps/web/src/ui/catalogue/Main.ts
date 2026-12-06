// The look catalogue's entry (`/__look`, dev builds only; `index.html` beside it loads it). The
// catalogue is its own small component, mounted with `BrowserHost`, with no brain and no socket:
// the scratch overlay's composers sit on the attachments component, whose Commands run over a
// connection that is never open and a store in memory. It takes its first theme from the address.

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
