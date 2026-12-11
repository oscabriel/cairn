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

export type HeldSecretVerdict =
  | "kept"
  | "run_ended"
  | "expired"
  | "settled"
  | "orphaned";

interface FileVerdict {
  readonly verdict: SecretFileVerdict;
  readonly approvalId: Option.Option<ApprovalId>;
  readonly threadId: Option.Option<ThreadId>;
}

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

const droppedLine = (
  approvalId: ApprovalId,
  threadId: ThreadId,
  why: HeldSecretVerdict
) =>
  Effect.logInfo("unused secret dropped from the vault").pipe(
    Effect.annotateLogs({
      event: "secret.dropped",
      approvalId,
      threadId,
      why,
    })
  );

const guarded = <E>(part: string, effect: Effect.Effect<void, E>) =>
  effect.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("the secret sweep failed", cause).pipe(
        Effect.annotateLogs({ part })
      )
    )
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

    const dropAfterFailedDelivery = Effect.fnUntraced(function* (
      approvalId: ApprovalId,
      file: string
    ) {
      yield* vault.removeRequestedSecret(approvalId).pipe(
        Effect.catchTags({
          VaultError: (cause) =>
            Effect.logWarning(
              "secret vault drop after a failed delivery failed",
              cause
            ).pipe(Effect.annotateLogs({ approvalId })),
        })
      );
      yield* fs.remove(`${file}.partial`, { force: true }).pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            Effect.logWarning("secret partial file removal failed", cause).pipe(
              Effect.annotateLogs({ approvalId })
            ),
        })
      );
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
          yield* vault.removeRequestedSecret(approvalId).pipe(
            Effect.catchTags({
              VaultError: (cause) =>
                Effect.logWarning(
                  "secret vault drop after delivery failed",
                  cause
                ).pipe(Effect.annotateLogs({ approvalId, threadId })),
            })
          );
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
              Effect.logWarning("secret file write failed", cause).pipe(
                Effect.annotateLogs({ approvalId, threadId }),
                Effect.andThen(dropAfterFailedDelivery(approvalId, file)),
                Effect.andThen(
                  Effect.fail(
                    new SecretDeliveryFailed({
                      approvalId,
                      message: `SecretFiles could not write the secret for approval ${approvalId} under ${folder}, so the brain dropped the value. Check that the brain may write there, then ask for the secret again.`,
                      retryable: true,
                    })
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
      const unbound = (verdict: SecretFileVerdict): FileVerdict => ({
        verdict,
        approvalId,
        threadId: Option.none(),
      });

      if (Option.isNone(writtenAt) || Option.isNone(approvalId)) {
        return unbound("orphaned");
      }

      if (
        DateTime.isLessThan(
          writtenAt.value,
          DateTime.subtractDuration(now, SECRET_MAX_AGE)
        )
      ) {
        return unbound("expired");
      }

      const approval = yield* approvalOf(approvalId.value);

      if (Option.isNone(approval)) {
        return unbound("orphaned");
      }

      const { threadId } = approval.value;
      const run = yield* runOf(threadId);

      return {
        verdict: Option.match(run, {
          onNone: (): SecretFileVerdict => "orphaned",
          onSome: (found): SecretFileVerdict =>
            runEndedSince(found, writtenAt.value) ? "run_ended" : "kept",
        }),
        approvalId,
        threadId: Option.some(threadId),
      } satisfies FileVerdict;
    });

    const heldVerdictOf = Effect.fnUntraced(function* (
      approvalId: ApprovalId,
      threadId: ThreadId
    ) {
      const approval = yield* approvalOf(approvalId);

      if (
        Option.isNone(approval) ||
        approval.value.kind !== "secret_request" ||
        approval.value.threadId !== threadId
      ) {
        return "orphaned" satisfies HeldSecretVerdict;
      }

      if (approval.value.status === "pending") {
        return "kept" satisfies HeldSecretVerdict;
      }

      if (!providedSecret(approval.value, threadId)) {
        return "settled" satisfies HeldSecretVerdict;
      }

      const run = yield* runOf(threadId);

      return Option.match(run, {
        onNone: (): HeldSecretVerdict => "orphaned",
        onSome: (found): HeldSecretVerdict =>
          found.activity === "working" ? "kept" : "run_ended",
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
            const found = yield* verdictOf(name, now);

            if (found.verdict === "kept") {
              return;
            }

            yield* fs.remove(path.join(folder, name), { force: true });
            yield* Effect.logInfo("secret file removed").pipe(
              Effect.annotateLogs({
                event: "secret.file_removed",
                why: found.verdict,
                ...Option.match(found.approvalId, {
                  onNone: () => ({ file: name }),
                  onSome: (approvalId) => ({ approvalId }),
                }),
                ...Option.match(found.threadId, {
                  onNone: () => ({}),
                  onSome: (threadId) => ({ threadId }),
                }),
              })
            );
          }),
        { discard: true }
      );
    });

    const sweepVault = Effect.gen(function* () {
      const now = yield* DateTime.now;
      const held = yield* Effect.forEach(
        yield* vault.requestedSecretIds,
        (approvalId) =>
          Effect.map(vault.requestedSecret(approvalId), (stored) =>
            Option.map(stored, (secret) => ({ approvalId, secret }))
          )
      );

      yield* Effect.forEach(
        held.flatMap(Option.toArray),
        ({ approvalId, secret }) =>
          Effect.gen(function* () {
            const verdict = DateTime.isLessThan(
              secret.givenAt,
              DateTime.subtractDuration(now, SECRET_MAX_AGE)
            )
              ? ("expired" satisfies HeldSecretVerdict)
              : yield* heldVerdictOf(approvalId, secret.threadId);

            if (verdict === "kept") {
              return;
            }

            yield* vault.removeRequestedSecret(approvalId);
            yield* droppedLine(approvalId, secret.threadId, verdict);
          }),
        { discard: true }
      );
    });

    const sweep = lock.withPermits(1)(
      Effect.all([guarded("files", sweepFiles), guarded("vault", sweepVault)], {
        discard: true,
      })
    );

    yield* sweep.pipe(Effect.repeat(Schedule.spaced(every)), Effect.forkScoped);

    return SecretFiles.of({ deliver });
  })
);
