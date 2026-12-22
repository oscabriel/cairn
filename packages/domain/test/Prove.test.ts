import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  LimitResumeArmed,
  LimitResumeRequested,
  Thread,
} from "../src/aggregates/Thread.ts";
import type { ThreadRecord, ThreadState } from "../src/aggregates/Thread.ts";
import {
  launchSpec,
  P1,
  R1,
  STORY_START,
  subagentOf,
  T1,
  T2,
  worktree,
} from "./Fixtures.ts";
import { PROOF_LIMIT_MILLIS, proveAggregate, proveCommand } from "./Prover.ts";
import type { CommandReport } from "./Prover.ts";
import { testLimit } from "./TestKit.ts";

const PROVE_LIMIT_MILLIS = 2 * PROOF_LIMIT_MILLIS;

const THREAD_PROOF_LIMIT_MILLIS = testLimit(120_000);

const PROVE_THREAD_LIMIT_MILLIS = 2 * THREAD_PROOF_LIMIT_MILLIS;

const THREAD_PROOFS_AT_ONCE = 4;

const mergedVerdicts = (reports: ReadonlyArray<CommandReport>) => {
  const merged: Record<string, Record<string, string>> = {};

  for (const report of reports) {
    for (const [invariant, verdicts] of Object.entries(report.verdicts)) {
      merged[invariant] = { ...merged[invariant], ...verdicts };
    }
  }

  return merged;
};

const proveThreadByCommand = Effect.forEach(
  Thread.definition.commands,
  (command) =>
    proveCommand("Thread", command.tag, {
      limitMillis: THREAD_PROOF_LIMIT_MILLIS,
    }),
  { concurrency: THREAD_PROOFS_AT_ONCE }
).pipe(
  Effect.map((reports) => ({
    broken: reports.flatMap((report) => report.broken),
    verdicts: mergedVerdicts(reports),
  }))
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
        const report = yield* proveAggregate("Project");

        expect({
          proved: report.proved,
          outside: report.outside,
          verdicts: report.verdicts,
        }).toStrictEqual({
          proved: true,
          outside: [],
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
    "proves Device and PeerBrain keep their state in its schema, with only the retired sighting left that no command writes",
    () =>
      Effect.gen(function* () {
        const [device, peer] = yield* Effect.all(
          [proveAggregate("Device"), proveAggregate("PeerBrain")],
          { concurrency: 2 }
        );

        expect({
          proved: [device.proved, peer.proved],
          outside: [device.outside, peer.outside],
          device: device.schemaVerdicts,
          peer: peer.schemaVerdicts,
        }).toStrictEqual({
          proved: [true, true],
          outside: [["DeviceTouched"], []],
          device: {
            PairDevice: "Proved",
            RenameDevice: "Proved",
            UpdatePush: "Proved",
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
        const report = yield* proveAggregate("Capacity");
        const bounded = {
          ConfigureCapacity: "Bounded",
          ReserveSlot: "Bounded",
          ReleaseSlot: "Bounded",
        };

        expect({
          broken: report.broken,
          verdicts: report.verdicts,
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
        const [account, settings] = yield* Effect.all(
          [proveAggregate("ProviderAccount"), proveAggregate("Settings")],
          { concurrency: 2 }
        );

        expect({
          broken: [...account.broken, ...settings.broken],
          account: account.verdicts,
          settings: settings.verdicts,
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
        const report = yield* proveThreadByCommand;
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
          SetToolSwitches: "Unknown: SetToolSwitches has more than 4096 paths",
          SetBudget: "NotTranslated",
          RecordRunState: "Unknown: RecordRunState has more than 4096 paths",
          RecordHandStop: "Unknown: RecordHandStop has more than 4096 paths",
          RecordHandLink: "Unknown: RecordHandLink has more than 4096 paths",
          CloseHandRun: "Unknown: CloseHandRun has more than 4096 paths",
          RequestStop: "Proved",
          RequestSubagentStop: "Proved",
          ArchiveThread: "Proved",
          UnarchiveThread: "Proved",
          DeleteChildThread: "Proved",
          CompactWhenIdle: "Proved",
          ArmLimitResume: "Proved",
          DisarmLimitResume: "Proved",
          RecordLimitResume:
            "Unknown: RecordLimitResume has more than 4096 paths",
          ResumeAfterLimit: "Proved",
          CountAutoWake: "Proved",
        };

        expect({
          broken: report.broken,
          verdicts: report.verdicts,
        }).toStrictEqual({
          broken: [],
          verdicts: {
            ModeWithinCeiling: kept,
            ScratchRootIsFullAccessOrReadOnly: kept,
            SpendIsNonNegative: kept,
          },
        });
      }),
    PROVE_THREAD_LIMIT_MILLIS
  );
});

const investigation: ThreadRecord = {
  _tag: "Thread",
  projectId: P1,
  lineage: Option.some(subagentOf(T1)),
  title: Option.none(),
  titleSource: Option.none(),
  model: Option.none(),
  workspace: worktree,
  origin: Option.none(),
  modeCeiling: "read-only",
  permissions: { mode: "read-only", allow: [] },
  budget: launchSpec().budget,
  spent: { tokens: 120, listMicros: 30, unpricedTokens: 4 },
  run: {
    activity: "idle",
    runId: Option.some(R1),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
  launched: true,
  stopRequested: false,
  wakeHeld: false,
  archived: false,
  deleted: false,
  requestedAt: STORY_START,
  doneWhen: Option.none(),
  autoWakes: Option.none(),
  stop: Option.none(),
  forkFrom: Option.none(),
  heldByPlanMode: Option.none(),
  limitResume: Option.none(),
  toolSwitches: { disabledSkills: [] },
};
const envelope = {
  id: T2,
  stream: `Thread/${T2}`,
  seq: 2,
  at: STORY_START,
  commandId: "c-1",
  correlationId: "c-1",
};
const frameOf = (state: ThreadState) =>
  state._tag === "Thread"
    ? {
        permissions: state.permissions,
        modeCeiling: state.modeCeiling,
        lineage: state.lineage,
        workspace: state.workspace,
        spent: state.spent,
      }
    : state;

describe("the limit resume events the prover reads as Unknown", () => {
  it("leaves a thread's permissions, ceiling, lineage, workspace and spend as they were", () => {
    const requested = Thread.definition.evolve.LimitResumeRequested(
      investigation,
      new LimitResumeRequested({ runId: R1 }),
      envelope
    );
    const armed = Thread.definition.evolve.LimitResumeArmed(
      investigation,
      new LimitResumeArmed({ runId: R1, at: STORY_START }),
      envelope
    );

    expect([frameOf(requested), frameOf(armed)]).toStrictEqual([
      frameOf(investigation),
      frameOf(investigation),
    ]);
  });
});
