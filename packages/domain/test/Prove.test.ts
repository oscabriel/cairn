import { existsSync, readFileSync, realpathSync } from "node:fs";

import * as Prove from "@alchemy.run/domain/Prove";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path, PlatformError } from "effect";

import { Capacity } from "../src/aggregates/Capacity.ts";
import { Device } from "../src/aggregates/Device.ts";
import { PeerBrain } from "../src/aggregates/PeerBrain.ts";
import { Project } from "../src/aggregates/Project.ts";
import { ProviderAccount } from "../src/aggregates/ProviderAccount.ts";
import { Settings } from "../src/aggregates/Settings.ts";
import { Thread } from "../src/aggregates/Thread.ts";
import { testLimit } from "./TestKit.ts";

const PROVE_LIMIT_MILLIS = testLimit(30_000);

const unreadable =
  (method: string, path: string) =>
  (cause: unknown): PlatformError.PlatformError =>
    PlatformError.systemError({
      _tag: "NotFound",
      module: "FileSystem",
      method,
      pathOrDescriptor: path,
      cause,
    });

const SourceFiles = Layer.merge(
  FileSystem.layerNoop({
    exists: (path) => Effect.sync(() => existsSync(path)),
    readFileString: (path) =>
      Effect.try({
        try: () => readFileSync(path, "utf-8"),
        catch: unreadable("readFileString", path),
      }),
    realPath: (path) =>
      Effect.try({
        try: () => realpathSync(path),
        catch: unreadable("realPath", path),
      }),
  }),
  Path.layer
);

const reportOn = (
  aggregate: Parameters<typeof Prove.report>[0],
  file: string
) =>
  Prove.report(aggregate, {
    source: new URL(`../src/aggregates/${file}.ts`, import.meta.url),
    suggest: false,
  }).pipe(Effect.provide(SourceFiles));

const verdicts = (report: Prove.Report) =>
  Object.fromEntries(
    report.invariants.map((invariant) => [
      invariant.name,
      Object.fromEntries(
        invariant.commands.map((command) => [
          command.command,
          command.verdict._tag,
        ])
      ),
    ])
  );

const schemaVerdicts = (report: Prove.Report) =>
  Object.fromEntries(
    report.commands.map((command) => [command.command, command.schema._tag])
  );

const broken = (report: Prove.Report) =>
  [
    ...report.commands.map((command) => command.schema),
    ...report.invariants.flatMap((invariant) =>
      invariant.commands.map((command) => command.verdict)
    ),
  ].filter(
    (verdict) =>
      verdict._tag === "Violated" ||
      verdict._tag === "Misread" ||
      verdict._tag === "Unconfirmed"
  );

const settingsVerdicts = {
  UpdateSettings: "NotTranslated",
  RecordLastUsedModel: "Bounded",
  SetFavoriteModel: "NotTranslated",
  LinkExecutor: "NotTranslated",
  UnlinkExecutor: "Bounded",
  SetAllowedOrigins: "NotTranslated",
  RemoveAlwaysAllowedTool: "Bounded",
};

describe("Prove.report on the aggregates", () => {
  it.live(
    "proves every Project invariant for every command",
    () =>
      Effect.gen(function* () {
        const report = yield* reportOn(Project, "Project");

        expect({
          proved: Prove.proved(report),
          verdicts: verdicts(report),
        }).toStrictEqual({
          proved: true,
          verdicts: {
            ScratchHoldsNoProjectThread: {
              AddProject: "Proved",
              RenameProject: "Proved",
              RemoveProject: "Proved",
              BindProjectThread: "Proved",
              ClearProjectThread: "Proved",
            },
          },
        });
      }),
    PROVE_LIMIT_MILLIS
  );

  it.live(
    "proves Device and PeerBrain keep their state in its schema",
    () =>
      Effect.gen(function* () {
        const device = yield* reportOn(Device, "Device");
        const peer = yield* reportOn(PeerBrain, "PeerBrain");

        expect({
          proved: [Prove.proved(device), Prove.proved(peer)],
          device: schemaVerdicts(device),
          peer: schemaVerdicts(peer),
        }).toStrictEqual({
          proved: [true, true],
          device: {
            PairDevice: "Proved",
            RenameDevice: "Proved",
            UpdatePush: "Proved",
            TouchDevice: "Proved",
            BindDeviceKey: "Proved",
            RevokeDevice: "Proved",
          },
          peer: {
            LinkPeerBrain: "Proved",
            RecordPeerStatus: "Proved",
            UnlinkPeerBrain: "Proved",
          },
        });
      }),
    PROVE_LIMIT_MILLIS
  );

  it.live(
    "finds no Capacity slot list of up to two that breaks its invariants",
    () =>
      Effect.gen(function* () {
        const report = yield* reportOn(Capacity, "Capacity");
        const bounded = {
          ConfigureCapacity: "Bounded",
          ReserveSlot: "Bounded",
          ReleaseSlot: "Bounded",
        };

        expect({
          broken: broken(report),
          verdicts: verdicts(report),
        }).toStrictEqual({
          broken: [],
          verdicts: { SlotsWithinMax: bounded, SlotsAreUnique: bounded },
        });
      }),
    PROVE_LIMIT_MILLIS
  );

  it.live(
    "finds nothing that breaks ProviderAccount or Settings where it can read them",
    () =>
      Effect.gen(function* () {
        const account = yield* reportOn(ProviderAccount, "ProviderAccount");
        const settings = yield* reportOn(Settings, "Settings");

        expect({
          broken: [...broken(account), ...broken(settings)],
          account: verdicts(account),
          settings: verdicts(settings),
        }).toStrictEqual({
          broken: [],
          account: {
            EnabledModelsAreSpecs: {
              ConnectProvider: "Bounded",
              RecordProbe: "NotTranslated",
              SetEnabledModels: "NotTranslated",
              RecordPlanWindow: "NotTranslated",
              DisconnectProvider: "Bounded",
            },
          },
          settings: {
            BridgeSlotCapInRange: settingsVerdicts,
            FavoriteModelsWithinMax: settingsVerdicts,
          },
        });
      }),
    PROVE_LIMIT_MILLIS
  );

  it.live(
    "proves MarkLaunched and the thread's own commands keep every Thread invariant",
    () =>
      Effect.gen(function* () {
        const report = yield* reportOn(Thread, "Thread");
        const kept = {
          RequestLaunch: "NotTranslated",
          MarkLaunched: "Proved",
          RetryLaunch: "Proved",
          RenameThread: "Proved",
          RegenerateTitle: "Proved",
          RecordGeneratedTitle: "Proved",
          SetModel: "Proved",
          SetPermissions: "Proved",
          SetInteractionMode: "Proved",
          SetToolSwitches: "Unknown",
          SetBudget: "NotTranslated",
          RecordRunState: "Unknown",
          RequestStop: "Proved",
          RequestSubagentStop: "Proved",
          ArchiveThread: "Proved",
          UnarchiveThread: "Proved",
          DeleteChildThread: "Proved",
          CompactWhenIdle: "Proved",
          ArmLimitResume: "Proved",
          DisarmLimitResume: "Proved",
          RecordLimitResume: "Proved",
          ResumeAfterLimit: "Proved",
          CountAutoWake: "Proved",
        };

        expect({
          broken: broken(report),
          verdicts: verdicts(report),
        }).toStrictEqual({
          broken: [],
          verdicts: {
            ModeWithinCeiling: kept,
            ScratchRootHasFullAccess: kept,
            SpendIsNonNegative: kept,
          },
        });
      }),
    PROVE_LIMIT_MILLIS
  );
});
