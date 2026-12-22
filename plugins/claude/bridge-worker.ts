import type { Provider } from "@earendil-works/pi-roam/v1";
import { loadProvider } from "@earendil-works/pi-roam/v1/worker";
import { Effect, Layer, ManagedRuntime } from "effect";

import { Claude } from "./bridge/Claude.ts";
import { bridgeLayer } from "./bridge/ClaudeBridge.ts";
import { ClaudeSettings } from "./bridge/ClaudeSettings.ts";

export interface WorkerBridge {
  readonly provider: Provider;
  readonly stop: (sessionId: string) => void;
  readonly close: () => Promise<void>;
}

export const openWorkerBridge = async (): Promise<WorkerBridge> => {
  const anthropic = await loadProvider("anthropic");

  const runtime = ManagedRuntime.make(
    bridgeLayer.pipe(
      Layer.provide(
        Layer.succeed(ClaudeSettings, {
          ...ClaudeSettings.defaultValue(),
          catalog: anthropic?.getModels() ?? [],
        })
      )
    )
  );

  const claude = await runtime.runPromise(Claude);

  return {
    provider: claude.provider,
    stop: (sessionId) => {
      runtime.runFork(claude.abortConversation(sessionId, Date.now()));
    },
    close: async () => {
      await runtime.runPromise(Effect.ignore(claude.beginClosing));
      await runtime.dispose();
    },
  };
};
