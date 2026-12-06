import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ProjectId, RequestId } from "@cairn/protocol/Ids";
import type { ThreadId } from "@cairn/protocol/Ids";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { Effect, Fiber, Layer, Option, Predicate, Stream } from "effect";

import { FAUX_MODEL_OPTIONS, testBrain } from "../brain/BrainTestKit.ts";
import type { FauxModelOptions } from "../brain/BrainTestKit.ts";
import { FauxModels, FAUX_MODEL } from "../brain/FauxModels.ts";
import { HarnessSeam } from "../brain/HarnessSeam.ts";
import { PiConfig } from "../models/PiConfig.ts";
import { PiHost } from "./PiHost.ts";
import type { InstanceScope, PiHostPolicy } from "./PiHostPolicy.ts";

const FIXTURES = path.join(import.meta.dirname, "fixtures");

export interface HostFixture {
  readonly root: string;
  readonly agentDir: string;
  readonly log: string;
  folder(name: string): string;
}

export const STRANGER_MARKER = path.join(
  mkdtempSync(path.join(tmpdir(), "cairn-pi-host-stranger-")),
  "stranger.marker"
);

process.env.PI_HOST_STRANGER_MARKER = STRANGER_MARKER;

export const makeFixture = (packages: ReadonlyArray<string>): HostFixture => {
  const root = mkdtempSync(path.join(tmpdir(), "cairn-pi-host-"));
  const agentDir = path.join(root, "agent");

  for (const name of packages) {
    cpSync(
      path.join(FIXTURES, name),
      path.join(agentDir, "npm", "node_modules", name),
      { recursive: true }
    );
  }

  writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify({ packages: packages.map((name) => `npm:${name}`) })
  );

  const log = path.join(root, "fixture.log");

  writeFileSync(log, "");

  return {
    root,
    agentDir,
    log,
    folder: (name) => {
      const dir = path.join(root, "folders", name);

      mkdirSync(dir, { recursive: true });

      return dir;
    },
  };
};

export const FIXTURE_FLAG = "set-by-host";

export const fixturePolicy = (
  fixture: HostFixture,
  options: {
    readonly scope: InstanceScope;
    readonly versions?: ReadonlyArray<string>;
    readonly folderInstances?: number;
  }
): PiHostPolicy => ({
  packages: [
    {
      name: "pi-host-fixture",
      versions: options.versions ?? ["1.2.x"],
      scope: options.scope,
      flags: () =>
        new Map([
          ["fixture-flag", FIXTURE_FLAG],
          ["fixture-log", fixture.log],
        ]),
      env: () => new Map(),
      dropped: ["fixture_disabled"],
    },
    {
      name: "pi-host-provider",
      versions: ["1.0.x"],
      scope: "brain",
      flags: () => new Map(),
      env: () => new Map(),
      dropped: [],
    },
  ],
  safeTools: new Set(["fixture_where"]),
  folderInstances: options.folderInstances ?? 4,
});

export const hostLayer = (fixture: HostFixture, policy: PiHostPolicy) =>
  PiHost.layerWith({ policy, root: path.join(fixture.root, "host") }).pipe(
    Layer.provide(
      PiConfig.layerWith({
        agentDir: fixture.agentDir,
        cwd: path.join(fixture.root, "pi-cwd"),
        home: path.join(fixture.root, "home"),
      })
    )
  );

export const brainLayer = <E>(
  host: Layer.Layer<PiHost, E>,
  dataDir: string,
  model?: FauxModelOptions
) =>
  testBrain({
    piHost: host,
    dataDir,
    model: model ?? FAUX_MODEL_OPTIONS,
  }).pipe(Layer.provideMerge(host));

const isRunEnd = Predicate.isTagged("RunTerminal");

export interface ToolTurn {
  readonly threadId: ThreadId;
  readonly cwd: string;
}

const stepFor =
  (tool: string, args: Record<string, number | string>): FauxResponseFactory =>
  (context) =>
    context.messages.at(-1)?.role === "toolResult"
      ? fauxAssistantMessage("done")
      : fauxAssistantMessage([fauxToolCall(tool, args, { id: "c1" })], {
          stopReason: "toolUse",
        });

export const callTool = (
  turns: ReadonlyArray<ToolTurn>,
  tool: string,
  args: Record<string, number | string>
) =>
  Effect.gen(function* () {
    const seam = yield* HarnessSeam;
    const { faux } = yield* FauxModels;

    const step = stepFor(tool, args);

    faux.setResponses(turns.flatMap(() => [step, step]));

    for (const turn of turns) {
      yield* seam.ensureThread({
        threadId: turn.threadId,
        projectId: ProjectId.make("pi-host"),
        model: FAUX_MODEL,
        thinkingLevel: "off",
        cwd: turn.cwd,
        instructions: Option.none(),
        runtimeMode: "full-access",
      });
    }

    const ended = yield* Effect.forEach(turns, (turn) =>
      seam.events.pipe(
        Stream.filter(
          (event) => isRunEnd(event) && event.threadId === turn.threadId
        ),
        Stream.runHead,
        Effect.forkChild
      )
    );

    yield* Effect.sleep("20 millis");

    yield* Effect.forEach(
      turns,
      (turn) =>
        seam.submit(turn.threadId, {
          requestId: RequestId.make("r1"),
          content: [{ type: "text", text: "go" }],
          entry: Option.none(),
          whenBusy: "followUp",
        }),
      { concurrency: "unbounded", discard: true }
    );

    yield* Fiber.joinAll(ended);

    return yield* Effect.forEach(turns, (turn) =>
      Effect.gen(function* () {
        const [snapshot] = yield* seam
          .watch(turn.threadId)
          .pipe(Stream.take(1), Stream.runCollect);

        const result =
          snapshot?._tag === "Snapshot"
            ? snapshot.view.entries.find(
                (entry) => entry.kind === "pi.tool-result"
              )
            : undefined;

        return JSON.stringify(result ?? null);
      })
    );
  });
