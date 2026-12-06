import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Layer } from "effect";

import { ExecutorLink } from "../executor/ExecutorLink.ts";
import { ExtensionSet } from "../ExtensionSet.ts";
import { isolateGitEnvironment } from "../git/GitTestKit.ts";
import { ModelHealth } from "../models/ModelHealth.ts";
import { isolatePiSetup } from "../models/PiConfigTestKit.ts";
import { PiModelSource } from "../models/PiModelSource.ts";
import { SettingsStore } from "../models/SettingsStore.ts";
import { PiHost } from "../pi-host/PiHost.ts";
import { ReachServicesTest } from "../reach/ReachTestKit.ts";
import { Subagents } from "../subagents/Subagents.ts";
import { BrainConfig } from "./BrainConfig.ts";
import type { CairnExtension } from "./Extensions.ts";
import { FauxModels } from "./FauxModels.ts";
import { PiDurableHarness } from "./PiDurableHarness.ts";

if (process.env.VITEST !== undefined) {
  isolatePiSetup();
  isolateGitEnvironment();
}

export type FauxModelOptions = Parameters<typeof FauxModels.layer>[0];

export const FAUX_MODEL_OPTIONS: FauxModelOptions = {
  tokensPerSecond: 4000,
  settings: { retry: { enabled: false } },
};

export const extensionTestServices = Layer.mergeAll(
  ExecutorLink.layerDisabled,
  ModelHealth.layerTest,
  SettingsStore.layerTest,
  ReachServicesTest
);

export interface ExtensionOptions<SE, SR, HE, HR, CE = never, CR = never> {
  readonly extra?: ReadonlyArray<CairnExtension>;
  readonly subagents?: Layer.Layer<Subagents, SE, SR>;
  readonly piHost?: Layer.Layer<PiHost, HE, HR>;
  readonly catalog?: Layer.Layer<PiModelSource, CE, CR>;
}

export const brainExtensions = <
  SE = never,
  SR = never,
  HE = never,
  HR = never,
  CE = never,
  CR = never,
>(
  options: ExtensionOptions<SE, SR, HE, HR, CE, CR> = {}
) => {
  const subagents: Layer.Layer<
    Subagents,
    SE | Layer.Error<typeof Subagents.layerTest>,
    SR | Layer.Services<typeof Subagents.layerTest>
  > = options.subagents ?? Subagents.layerTest;

  const piHost: Layer.Layer<PiHost, HE, HR> =
    options.piHost ?? PiHost.layerEmpty;

  const catalog: Layer.Layer<
    PiModelSource,
    CE,
    CR | Layer.Services<typeof PiModelSource.layerFromModelSource>
  > = options.catalog ?? PiModelSource.layerFromModelSource;

  return (
    options.extra === undefined
      ? ExtensionSet.layer
      : ExtensionSet.withExtra(options.extra)
  ).pipe(
    Layer.provide(subagents),
    Layer.provide(piHost),
    Layer.provide(extensionTestServices),
    Layer.provide(catalog)
  );
};

export interface TestBrainOptions<SE, SR, HE, HR> extends ExtensionOptions<
  SE,
  SR,
  HE,
  HR
> {
  readonly model?: FauxModelOptions;
  readonly dataDir?: string;
}

export const testBrain = <SE = never, SR = never, HE = never, HR = never>(
  options: TestBrainOptions<SE, SR, HE, HR> = {}
) =>
  PiDurableHarness.layer.pipe(
    Layer.provideMerge(brainExtensions(options)),
    Layer.provideMerge(FauxModels.layer(options.model ?? FAUX_MODEL_OPTIONS)),
    Layer.provide(
      BrainConfig.layerFrom(
        options.dataDir ?? mkdtempSync(path.join(tmpdir(), "cairn-brain-"))
      )
    )
  );
