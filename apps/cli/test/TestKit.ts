import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { BrainServer, brainServer } from "@cairn/server/BrainServer";
import type { BrainConfigInput } from "@cairn/server/config/BrainConfig";
import { EMPTY_PATCH } from "@cairn/server/config/BrainConfig";
import { NodeServices } from "@effect/platform-node";
import {
  ConfigProvider,
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Ref,
  Scope,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";

import { run } from "../src/Cli.ts";
import { CliOutput } from "../src/CliOutput.ts";

export const TEST_SLACK = Math.max(
  1,
  Number(process.env.CAIRN_TEST_SLACK ?? "1") || 1
);

export const testLimit = (millis: number): number =>
  Math.ceil(millis * TEST_SLACK);

export const tempDir = (prefix: string) =>
  Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), prefix))),
    (dir) =>
      Effect.sync(() => {
        rmSync(dir, { recursive: true, force: true });
      })
  );

export const testConfigInput = (
  dataDir: string,
  patch: Partial<typeof EMPTY_PATCH> = {}
): BrainConfigInput => ({
  dataDir,
  version: Option.some("test"),
  patch: {
    ...EMPTY_PATCH,
    listenHost: Option.some("127.0.0.1"),
    port: Option.some(0),
    authMode: Option.some("token"),
    mdns: Option.some(false),
    ...patch,
  },
});

export interface Captured {
  readonly out: ReadonlyArray<string>;
  readonly err: ReadonlyArray<string>;
}

export interface Invocation extends Captured {
  readonly code: number;
  readonly text: string;
}

const captureLayer = (lines: Ref.Ref<Captured>) =>
  Layer.succeed(
    CliOutput,
    CliOutput.of({
      out: (line) =>
        Ref.update(lines, (current) => ({
          out: [...current.out, line],
          err: current.err,
        })),
      err: (line) =>
        Ref.update(lines, (current) => ({
          out: current.out,
          err: [...current.err, line],
        })),
    })
  );

const environmentLayer = (
  lines: Ref.Ref<Captured>,
  env: Readonly<Record<string, string>>
) =>
  Layer.mergeAll(
    captureLayer(lines),
    NodeServices.layer,
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
    ConfigProvider.layer(ConfigProvider.fromUnknown(env))
  );

export const textOf = (captured: Captured): string =>
  [...captured.out, ...captured.err].join("\n");

export const cli = (
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {}
) =>
  Effect.gen(function* () {
    const lines = yield* Ref.make<Captured>({ out: [], err: [] });
    const code = yield* run(argv).pipe(
      Effect.provide(environmentLayer(lines, env))
    );
    const captured = yield* Ref.get(lines);

    return { code, ...captured, text: textOf(captured) } satisfies Invocation;
  });

export const startCli = (
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {}
) =>
  Effect.gen(function* () {
    const lines = yield* Ref.make<Captured>({ out: [], err: [] });
    const fiber = yield* run(argv).pipe(
      Effect.provide(environmentLayer(lines, env)),
      Effect.forkChild
    );

    return { fiber, read: Ref.get(lines), stop: Fiber.interrupt(fiber) };
  });

export const bootBrain = (
  dataDir: string,
  patch: Parameters<typeof testConfigInput>[1] = {}
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      brainServer({
        config: Option.some(testConfigInput(dataDir, patch)),
        domainStore: "sqlite",
        harnessStore: "sqlite",
        harnessModels: Option.none(),
        bridge: false,
        agentDir: Option.none(),
      }),
      scope
    ).pipe(Effect.orDie);

    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));

    return Context.get(context, BrainServer);
  });

export const reachable = (url: string) =>
  Effect.promise(async () => {
    try {
      const response = await fetch(url);

      return response.ok;
    } catch {
      return false;
    }
  });
