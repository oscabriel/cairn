import type * as Domain from "@alchemy.run/domain";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { Layer } from "effect";
import type { SecureRandom } from "effect/crypto";
import type { WorkflowEngine } from "effect/workflow";

import {
  AuthMiddlewareLive,
  DeviceGrants,
  SpikeAuthConfig,
  SpikeServerLive,
} from "./SpikeAuth.ts";
import { CairnSpike, CairnSpikeHandlers } from "./SpikeModel.ts";
import type { PiSignalPort } from "./SpikeModel.ts";
import {
  HarnessSlot,
  PiSignalPortLive,
  SpikePiConfig,
  SpikePiHarness,
  ToolDomain,
} from "./SpikePiHarness.ts";

export type DomainPlatform = Layer.Layer<
  Domain.Platform | WorkflowEngine.WorkflowEngine | SecureRandom.SecureRandom
>;

export interface SpikeWorldOptions {
  readonly platform: DomainPlatform;
  readonly dataDir: string;
  readonly brainId: string;
  readonly allowedOrigins: ReadonlyArray<string>;
  readonly script?: FauxResponseFactory;
  readonly port?: number;
  readonly wsTicketTtlMillis?: number;
  readonly signalPort?: Layer.Layer<PiSignalPort, never, HarnessSlot>;
}

export const spikeWorld = (options: SpikeWorldOptions) => {
  const model = CairnSpike.layer(CairnSpikeHandlers).pipe(
    Layer.provide(options.signalPort ?? PiSignalPortLive),
    Layer.provide(options.platform)
  );

  const pi = SpikePiHarness.layer.pipe(
    Layer.provide(ToolDomain.layer),
    Layer.provide(
      Layer.succeed(SpikePiConfig, {
        dataDir: options.dataDir,
        ...(options.script === undefined ? {} : { script: options.script }),
      })
    )
  );

  const config = Layer.succeed(SpikeAuthConfig, {
    brainId: options.brainId,
    allowedOrigins: options.allowedOrigins,
    dataDir: options.dataDir,
    ...(options.port === undefined ? {} : { port: options.port }),
    ...(options.wsTicketTtlMillis === undefined
      ? {}
      : { wsTicketTtlMillis: options.wsTicketTtlMillis }),
  });

  return Layer.mergeAll(pi, SpikeServerLive).pipe(
    Layer.provideMerge(AuthMiddlewareLive),
    Layer.provideMerge(DeviceGrants.layer),
    Layer.provideMerge(model),
    Layer.provideMerge(HarnessSlot.layer),
    Layer.provideMerge(config)
  );
};
