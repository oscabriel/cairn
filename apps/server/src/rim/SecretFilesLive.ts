import path from "node:path";

import { Approval } from "@cairn/domain/aggregates/Approval";
import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { Thread } from "@cairn/domain/aggregates/Thread";
import type { RunState } from "@cairn/domain/aggregates/Thread";
import { ApprovalId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import {
  SecretDeliveryFailed,
  SecretFilePath,
  SecretFiles,
} from "@cairn/harness/tools/SecretFiles";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schedule,
  Schema,
  Semaphore,
} from "effect";

import { BrainConfig } from "../config/BrainConfig.ts";
import { DomainAccess } from "../model/DomainAccess.ts";

export const SECRETS_FOLDER = "secrets";

export const SECRET_MAX_AGE = Duration.hours(24);

export const SECRET_FILE_MODE = 0o600;

export const SECRETS_FOLDER_MODE = 0o700;

export const SecretSweepInterval = Context.Reference<Duration.Duration>(
  "cairn/server/rim/SecretFilesLive/SecretSweepInterval",
  { defaultValue: () => Duration.seconds(5) }
);

export const secretsFolderOf = (dataDir: string): string =>
  path.join(dataDir, SECRETS_FOLDER);

export type SecretFileVerdict = "kept" | "run_ended" | "expired" | "orphaned";

export const runEndedSince = (
  run: RunState,
  writtenAt: DateTime.Utc
): boolean =>
  run.activity !== "working" &&
  Option.exists(run.endedAt, (endedAt) =>
    DateTime.isGreaterThanOrEqualTo(endedAt, writtenAt)
  );

const decodeApprovalId = Schema.decodeUnknownOption(ApprovalId);

const decodePath = Schema.decodeUnknownOption(SecretFilePath);

const encoder = new TextEncoder();

const providedSecret = (
  approval: RequestedApproval,
  threadId: ThreadId
): boolean =>
  approval.kind === "secret_request" &&
  approval.threadId === threadId &&
  approval.status === "answered" &&
  Option.exists(
    approval.answer,
    (answer) =>
      answer._tag === "secret_request" && answer.decision === "provided"
  );

export const SecretFilesLive = Layer.effect(
  SecretFiles,
  Effect.gen(function* () {
    const config = yield* BrainConfig;
    const vault = yield* CredentialVault;
    const access = yield* DomainAccess;
    const fs = yield* FileSystem.FileSystem;
    const every = yield* SecretSweepInterval;
    const lock = yield* Semaphore.make(1);
    const folder = secretsFolderOf(config.dataDir);

    const approvalOf = (approvalId: ApprovalId) =>
      access.run(
        Effect.gen(function* () {
          const approvals = yield* Approval;
          const state = yield* approvals.get(approvalId);

          return state._tag === "Requested"
            ? Option.some(state)
            : Option.none();
        })
      );

    const runOf = (threadId: ThreadId) =>
      access.run(
        Effect.gen(function* () {
          const threads = yield* Thread;
          const state = yield* threads.get(threadId);

          return state._tag === "Thread"
            ? Option.some(state.run)
            : Option.none<RunState>();
        })
      );

    const writeOwnerOnly = Effect.fnUntraced(function* (
      file: string,
      value: Redacted.Redacted
    ) {
      const partial = `${file}.partial`;

      yield* fs.makeDirectory(folder, {
        recursive: true,
        mode: SECRETS_FOLDER_MODE,
      });
      yield* fs.chmod(folder, SECRETS_FOLDER_MODE);
      yield* fs.remove(partial, { force: true });
      yield* fs.writeFile(partial, encoder.encode(Redacted.value(value)), {
        mode: SECRET_FILE_MODE,
      });
      yield* fs.chmod(partial, SECRET_FILE_MODE);
      yield* fs.rename(partial, file);
    });

    const failed = (approvalId: ApprovalId) => () =>
      new SecretDeliveryFailed({
        approvalId,
        message: `SecretFiles could not write the secret for approval ${approvalId} under ${folder}. Check that the brain may write there; the value stays in the vault for a retry.`,
        retryable: true,
      });

    const deliver = Effect.fn("SecretFiles.deliver")(function* (
      approvalId: ApprovalId,
      threadId: ThreadId
    ) {
      const approval = yield* approvalOf(approvalId);

      if (
        !Option.exists(approval, (found) => providedSecret(found, threadId))
      ) {
        return Option.none<SecretFilePath>();
      }

      const file = path.join(folder, approvalId);

      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          if (yield* fs.exists(file)) {
            return decodePath(file);
          }

          const stored = yield* vault.requestedSecret(approvalId);

          if (Option.isNone(stored) || stored.value.threadId !== threadId) {
            return Option.none<SecretFilePath>();
          }

          yield* writeOwnerOnly(file, stored.value.value);
          yield* vault.removeRequestedSecret(approvalId);
          yield* Effect.logInfo("secret delivered to a file").pipe(
            Effect.annotateLogs({
              event: "secret.delivered",
              approvalId,
              threadId,
            })
          );

          return decodePath(file);
        }).pipe(
          Effect.catchTags({
            PlatformError: (cause) =>
              Effect.fail(failed(approvalId)()).pipe(
                Effect.tapError(() =>
                  Effect.logWarning("secret file write failed", cause).pipe(
                    Effect.annotateLogs({ approvalId })
                  )
                )
              ),
            VaultError: (cause) =>
              Effect.fail(failed(approvalId)()).pipe(
                Effect.tapError(() =>
                  Effect.logWarning("secret vault read failed", cause).pipe(
                    Effect.annotateLogs({ approvalId })
                  )
                )
              ),
          })
        )
      );
    });

    const verdictOf = Effect.fnUntraced(function* (
      name: string,
      now: DateTime.Utc
    ) {
      const writtenAt = Option.flatMap(
        (yield* fs.stat(path.join(folder, name))).mtime,
        DateTime.make
      );
      const approvalId = decodeApprovalId(name);

      if (Option.isNone(writtenAt) || Option.isNone(approvalId)) {
        return "orphaned" satisfies SecretFileVerdict;
      }

      if (
        DateTime.isLessThan(
          writtenAt.value,
          DateTime.subtractDuration(now, SECRET_MAX_AGE)
        )
      ) {
        return "expired" satisfies SecretFileVerdict;
      }

      const approval = yield* approvalOf(approvalId.value);

      if (Option.isNone(approval)) {
        return "orphaned" satisfies SecretFileVerdict;
      }

      const run = yield* runOf(approval.value.threadId);

      return Option.match(run, {
        onNone: (): SecretFileVerdict => "orphaned",
        onSome: (found): SecretFileVerdict =>
          runEndedSince(found, writtenAt.value) ? "run_ended" : "kept",
      });
    });

    const sweepFiles = Effect.gen(function* () {
      if (!(yield* fs.exists(folder))) {
        return;
      }

      const now = yield* DateTime.now;
      const names = yield* fs.readDirectory(folder);

      yield* Effect.forEach(
        names,
        (name) =>
          Effect.gen(function* () {
            const verdict = yield* verdictOf(name, now);

            if (verdict === "kept") {
              return;
            }

            yield* fs.remove(path.join(folder, name), { force: true });
            yield* Effect.logInfo("secret file removed").pipe(
              Effect.annotateLogs({
                event: "secret.file_removed",
                file: name,
                why: verdict,
              })
            );
          }),
        { discard: true }
      );
    });

    const sweepVault = Effect.gen(function* () {
      const now = yield* DateTime.now;
      const dropped = yield* vault.dropRequestedSecretsGivenBefore(
        DateTime.subtractDuration(now, SECRET_MAX_AGE)
      );

      yield* Effect.forEach(
        dropped,
        (approvalId) =>
          Effect.logInfo("unused secret dropped from the vault").pipe(
            Effect.annotateLogs({ event: "secret.expired", approvalId })
          ),
        { discard: true }
      );
    });

    const sweep = lock.withPermits(1)(
      Effect.all([sweepFiles, sweepVault], { discard: true })
    );

    yield* sweep.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the secret sweep failed", cause)
      ),
      Effect.repeat(Schedule.spaced(every)),
      Effect.forkScoped
    );

    return SecretFiles.of({ deliver });
  })
);
