import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Option } from "effect";

import type { BrainConfigInput } from "../src/config/BrainConfig.ts";
import { EMPTY_PATCH } from "../src/config/BrainConfig.ts";

export const TEST_SLACK = Math.max(
  1,
  Number(process.env.CAIRN_TEST_SLACK ?? "1") || 1
);

export const testLimit = (millis: number): number =>
  Math.ceil(millis * TEST_SLACK);

export const SERVER_ROOT = path.resolve(import.meta.dirname, "..");

export const SOURCE_ROOT = path.join(SERVER_ROOT, "src");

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
