import { mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AnswerApproval, Approval } from "@cairn/domain/aggregates/Approval";
import { asSystem } from "@cairn/domain/AsSystem";
import { ApprovalId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import {
  DisplayText,
  NO_LIMIT_BUDGET,
  SecretLabel,
  Title,
} from "@cairn/domain/Types";
import { ApprovalRequester } from "@cairn/harness/tools/ApprovalGate";
import { SecretFiles } from "@cairn/harness/tools/SecretFiles";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Logger,
  Option,
  Redacted,
  References,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";

import { BrainConfig } from "../src/config/BrainConfig.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { ApprovalRequesterLive } from "../src/rim/ApprovalRequesterLive.ts";
import {
  SecretFilesLive,
  SecretSweepInterval,
} from "../src/rim/SecretFilesLive.ts";
import {
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const SWEEP_LIMIT = testLimit(60_000);

const VALUE = "sk-sweepSecretValue-5c1d";

const DAY_AND_AN_HOUR = Duration.hours(25);

const ids = {
  projectId: ProjectId.make("p-secret-sweep"),
  threadId: ThreadId.make("t-secret-sweep"),
};

const openProject = (brain: Brain, root: string) =>
  Effect.gen(function* () {
    const device = yield* pairDevice(brain, "Sweep laptop");

    yield* withApi(brain, device.token, (api) =>
      Effect.gen(function* () {
        yield* api.AddProject({
          projectId: ids.projectId,
          title: Title.make("Sweep"),
          root,
          isScratch: false,
        });
        yield* api.LaunchProjectThread(
          {
            threadId: ids.threadId,
            projectId: ids.projectId,
            launch: {
              title: Option.none(),
              model: Option.some(FAUX_MODEL),
              workspace: {
                _tag: "ProjectCheckout",
                branch: Option.none(),
                path: Option.none(),
              },
              modeCeiling: "full-access",
              permissions: { mode: "full-access", allow: [] },
              budget: NO_LIMIT_BUDGET,
            },
          },
          { consistency: "strong" }
        );
        yield* eventually(
          "the thread to be known",
          api.ThreadDetailView.get(ids.threadId),
          (detail) => detail !== null && detail.thread._tag === "Thread"
        );
      })
    );
  });

const askSecret = (brain: Brain, approvalId: ApprovalId) =>
  Effect.gen(function* () {
    const requester = yield* ApprovalRequester;

    yield* requester.askSecret({
      approvalId,
      threadId: ids.threadId,
      label: SecretLabel.make("Sweep token"),
      reason: DisplayText.make("To check the sweep."),
    });
  }).pipe(
    Effect.provide(
      ApprovalRequesterLive.pipe(
        Layer.provide(Layer.succeed(DomainAccess, brain.access))
      )
    )
  );

const answer = (
  brain: Brain,
  approvalId: ApprovalId,
  decision: "provided" | "declined"
) =>
  brain.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;

      yield* approvals
        .send(
          new AnswerApproval({
            approvalId,
            answer: { _tag: "secret_request", decision },
            decider: Option.some({ _tag: "User", deviceId: Option.none() }),
          })
        )
        .pipe(asSystem("secret-sweep-test"));
    })
  );

const memoryVault = Effect.map(
  Layer.build(CredentialVault.layerMemory),
  (context) => Context.get(context, CredentialVault)
);

const give = (
  vault: CredentialVault["Service"],
  approvalId: ApprovalId,
  age: Duration.Duration = Duration.zero
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;

    yield* vault.putRequestedSecret(approvalId, {
      threadId: ids.threadId,
      value: Redacted.make(VALUE),
      givenAt: DateTime.subtractDuration(now, age),
    });
  });

const startFiles = (
  brain: Brain,
  vault: CredentialVault["Service"],
  dataDir: string,
  every: Duration.Duration
) =>
  Effect.map(
    Layer.build(
      SecretFilesLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            BrainConfig.layerFrom(testConfigInput(dataDir)).pipe(
              Layer.provide(
                Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto)
              )
            ),
            Layer.succeed(CredentialVault, vault),
            Layer.succeed(DomainAccess, brain.access),
            NodeServices.layer,
            Layer.succeed(SecretSweepInterval, every)
          )
        )
      )
    ),
    (context) => Context.get(context, SecretFiles)
  );

const LogLine = Schema.fromJsonString(
  Schema.Struct({
    annotations: Schema.Record(Schema.String, Schema.Unknown),
  })
);

const decodeLogLine = Schema.decodeUnknownOption(LogLine);

const linesOf = (
  logs: ReadonlyArray<string>,
  event: string
): ReadonlyArray<ReadonlyArray<unknown>> =>
  logs
    .flatMap((line) =>
      Option.toArray(decodeLogLine(line)).flatMap(({ annotations }) =>
        annotations.event === event
          ? [[annotations.why, annotations.approvalId, annotations.threadId]]
          : []
      )
    )
    .toSorted((left, right) => String(left[1]).localeCompare(String(right[1])));

const capturing =
  (logs: Array<string>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(
        Logger.CurrentLoggers,
        new Set([
          Logger.map(Logger.formatJson, (line) => {
            logs.push(line);
          }),
        ])
      ),
      Effect.provideService(References.MinimumLogLevel, "All")
    );

const bootWithThread = Effect.gen(function* () {
  const dir = yield* tempDir("cairn-secret-sweep-");
  const root = path.join(dir, "project");

  mkdirSync(root);

  const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });

  yield* Effect.addFinalizer(() => brain.stop);
  yield* openProject(brain, root);

  return { dir, brain };
});

describe("the secret sweep", () => {
  it.live(
    "removes files that expired or lost their request, and drops vault values no tool can take any more",
    () =>
      Effect.gen(function* () {
        const logs: Array<string> = [];
        const { dir, brain } = yield* bootWithThread;
        const pending = ApprovalId.make("secret.pending");
        const old = ApprovalId.make("secret.old");
        const declined = ApprovalId.make("secret.declined");
        const idle = ApprovalId.make("secret.idle");
        const unknown = ApprovalId.make("secret.unknown");

        yield* Effect.forEach(
          [pending, old, declined, idle],
          (approvalId) => askSecret(brain, approvalId),
          { discard: true }
        );
        yield* answer(brain, declined, "declined");
        yield* answer(brain, idle, "provided");

        const dataDir = path.join(dir, "sweeper");
        const folder = path.join(dataDir, "secrets");
        const backThen =
          DateTime.toEpochMillis(
            DateTime.subtractDuration(yield* DateTime.now, DAY_AND_AN_HOUR)
          ) / 1000;

        mkdirSync(folder, { recursive: true });

        for (const name of [pending, old, unknown]) {
          writeFileSync(path.join(folder, name), VALUE, { mode: 0o600 });
        }

        utimesSync(path.join(folder, old), backThen, backThen);

        const vault = yield* memoryVault;

        yield* give(vault, pending);
        yield* give(vault, old, DAY_AND_AN_HOUR);
        yield* give(vault, declined);
        yield* give(vault, idle);
        yield* give(vault, unknown);

        yield* startFiles(brain, vault, dataDir, Duration.millis(50)).pipe(
          capturing(logs)
        );

        const left = yield* eventually(
          "the sweep to leave only the pending request",
          Effect.map(vault.requestedSecretIds, (held) => ({
            held: held.toSorted(),
            files: readdirSync(folder).toSorted(),
          })),
          (found) => found.held.length === 1 && found.files.length === 1
        );

        expect({
          left,
          removed: linesOf(logs, "secret.file_removed"),
          dropped: linesOf(logs, "secret.dropped"),
          logsHoldingIt: logs.filter((line) => line.includes(VALUE)).length,
        }).toStrictEqual({
          left: { held: [pending], files: [pending] },
          removed: [
            ["expired", old, undefined],
            ["orphaned", unknown, undefined],
          ],
          dropped: [
            ["settled", declined, ids.threadId],
            ["run_ended", idle, ids.threadId],
            ["expired", old, ids.threadId],
            ["orphaned", unknown, ids.threadId],
          ],
          logsHoldingIt: 0,
        });
      }).pipe(Effect.scoped),
    SWEEP_LIMIT
  );

  it.live(
    "drops the value from the vault when its file cannot be written",
    () =>
      Effect.gen(function* () {
        const { dir, brain } = yield* bootWithThread;
        const sentinel = ApprovalId.make("secret.sentinel");
        const given = ApprovalId.make("secret.given");
        const dataDir = path.join(dir, "blocked");

        mkdirSync(dataDir);
        writeFileSync(path.join(dataDir, "secrets"), "not a folder");

        yield* askSecret(brain, given);
        yield* answer(brain, given, "provided");

        const vault = yield* memoryVault;

        yield* give(vault, sentinel);

        const files = yield* startFiles(
          brain,
          vault,
          dataDir,
          Duration.hours(1)
        );

        yield* eventually(
          "the first sweep to finish",
          vault.requestedSecretIds,
          (held) => held.length === 0
        );
        yield* give(vault, given);

        const failure = yield* Effect.flip(files.deliver(given, ids.threadId));

        expect({
          failure: { tag: failure._tag, approvalId: failure.approvalId },
          held: yield* vault.requestedSecretIds,
        }).toStrictEqual({
          failure: { tag: "SecretDeliveryFailed", approvalId: given },
          held: [],
        });
      }).pipe(Effect.scoped),
    SWEEP_LIMIT
  );
});
