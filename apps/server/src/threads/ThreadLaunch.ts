import { createHash } from "node:crypto";
import path from "node:path";

import { CommandId } from "@cairn/protocol/Ids";
import type { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import type {
  ThreadLaunchInput,
  ThreadLaunchResult,
} from "@cairn/protocol/Launch";
import type { ProjectShell } from "@cairn/protocol/Shell";
import { ThreadRename } from "@cairn/protocol/ShellCommands";
import { NOTICE_ENTRY_KIND } from "@cairn/protocol/Thread";
import type { NoticeEntryData } from "@cairn/protocol/Thread";
import {
  Cause,
  Context,
  Effect,
  Fiber,
  FiberMap,
  Latch,
  Layer,
  Match,
  Option,
  Predicate,
  Schedule,
  Schema,
} from "effect";

import { HarnessSeam } from "../brain/HarnessSeam.ts";
import { ServerConfig } from "../Config.ts";
import { Projects } from "../projects/Projects.ts";
import { ScratchProject } from "../projects/ScratchProject.ts";
import {
  isTemporaryWorktreeBranch,
  worktreePathFor,
  worktreeRepoKey,
  Worktrees,
} from "../projects/Worktrees.ts";
import { CommandReceipts } from "../shell/CommandReceipts.ts";
import { EventSink } from "../shell/EventSink.ts";
import {
  emptyActivityPatch,
  ThreadActivityUpdate,
  ThreadCreate,
  ThreadWorkspaceUpdate,
} from "../shell/ShellCommands.ts";
import type { ShellCommandRejection } from "../shell/ShellCommands.ts";
import { isLiveThread, ThreadRows } from "../shell/ThreadRows.ts";
import { BranchNames } from "./BranchNames.ts";
import { LaunchStore } from "./LaunchStore.ts";
import type { LaunchRow, LaunchStoreError } from "./LaunchStore.ts";
import { placeholderTitle, ThreadTitles } from "./ThreadTitles.ts";
import { logTurnSubmitted, TurnContent } from "./TurnContent.ts";
import type { TurnContentError } from "./TurnContent.ts";

export class LaunchError extends Schema.TaggedError<LaunchError>()(
  "LaunchError",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "project_not_found",
      "invalid_input",
      "thread_exists",
      "unavailable",
    ]),
    field: Schema.OptionFromNullOr(Schema.String),
  }
) {}

class LaunchStepFailed extends Schema.TaggedError<LaunchStepFailed>()(
  "LaunchStepFailed",
  {
    message: Schema.String,
    step: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export const derivedCommandId = (commandId: CommandId, step: string) => {
  const hash = createHash("sha256")
    .update(`${commandId}:${step}`)
    .digest("hex");

  const time = commandId.replaceAll("-", "").slice(0, 12);
  const variant = (8 + (Number.parseInt(hash.charAt(3), 16) % 4)).toString(16);

  return CommandId.make(
    [
      time.slice(0, 8),
      time.slice(8, 12),
      `7${hash.slice(0, 3)}`,
      `${variant}${hash.slice(4, 7)}`,
      hash.slice(7, 19),
    ].join("-")
  );
};

const stepFailed = (step: string) => (cause: { readonly message: string }) =>
  new LaunchStepFailed({ message: cause.message, step, cause });

const unavailable = (cause: { readonly message: string }) =>
  new LaunchError({
    message: `The launch could not reach cairn.sqlite: ${cause.message}`,
    reason: "unavailable",
    field: Option.none(),
  });

const refused = (failure: ShellCommandRejection): LaunchError =>
  Match.valueTags(failure, {
    ShellTargetNotFound: (target) =>
      new LaunchError({
        message: target.message,
        reason: "project_not_found",
        field: Option.some("projectId"),
      }),
    ShellCommandConflict: (conflict) =>
      new LaunchError({
        message: conflict.message,
        reason: "thread_exists",
        field: Option.some("threadId"),
      }),
    ShellCommandInvalid: (invalid) =>
      new LaunchError({
        message: invalid.message,
        reason: "invalid_input",
        field: invalid.field,
      }),
    ProjectWorkspaceConflictError: unavailable,
  });

const LAUNCH_ROW_REMOVE_RETRY = {
  times: 4,
  schedule: Schedule.spaced("250 millis"),
};

export const STOPPED_BEFORE_START = "Stopped before the thread started.";

const awaitKey = <K>(map: FiberMap.FiberMap<K>, key: K) =>
  FiberMap.get(map, key).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (fiber) => Effect.ignore(Fiber.await(fiber)),
      })
    )
  );

export class ThreadLaunch extends Context.Service<
  ThreadLaunch,
  {
    launch(
      input: ThreadLaunchInput,
      from: string
    ): Effect.Effect<ThreadLaunchResult, LaunchError | TurnContentError>;
    readonly resumePending: Effect.Effect<void>;
    settled(threadId: ThreadId): Effect.Effect<void>;
    follow(threadId: ThreadId): Effect.Effect<boolean>;
    cancel(threadId: ThreadId): Effect.Effect<boolean, LaunchStoreError>;
  }
>()("cairn/server/threads/ThreadLaunch") {
  static readonly layerNoDeps = Layer.effect(
    ThreadLaunch,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const sink = yield* EventSink;
      const receipts = yield* CommandReceipts;
      const projects = yield* Projects;
      const threadRows = yield* ThreadRows;
      const launches = yield* LaunchStore;
      const scratch = yield* ScratchProject;
      const worktrees = yield* Worktrees;
      const seam = yield* HarnessSeam;
      const turns = yield* TurnContent;
      const titles = yield* ThreadTitles;
      const branchNames = yield* BranchNames;

      const worktreesDir = path.join(config.dataDir, "worktrees");
      const running = yield* FiberMap.make<ThreadId>();
      const naming = yield* FiberMap.make<string>();

      const admissions = new Map<ThreadId, Latch.Latch>();

      const admitting = <A, E, R>(
        threadId: ThreadId,
        effect: Effect.Effect<A, E, R>
      ) =>
        Effect.gen(function* () {
          if (admissions.has(threadId)) {
            return yield* effect;
          }

          const done = yield* Latch.make(false);

          admissions.set(threadId, done);

          return yield* effect.pipe(
            Effect.ensuring(
              Effect.suspend(() => {
                admissions.delete(threadId);

                return done.open;
              })
            )
          );
        });

      const awaitAdmission = (threadId: ThreadId) =>
        Effect.suspend(() => {
          const admission = admissions.get(threadId);

          return admission === undefined
            ? Effect.succeed(false)
            : Effect.as(admission.await, true);
        });

      const commit = (
        step: string,
        command: Parameters<typeof sink.commitCommand>[0]
      ) => sink.commitCommand(command).pipe(Effect.mapError(stepFailed(step)));

      const markFailed = Effect.fnUntraced(function* (
        row: LaunchRow,
        message: string
      ) {
        yield* sink
          .commitCommand(
            ThreadActivityUpdate.make({
              commandId: derivedCommandId(row.input.commandId, "failed"),
              threadId: row.input.threadId,
              patch: {
                ...emptyActivityPatch,
                activity: Option.some("failed"),
                lastError: Option.some(Option.some(message.slice(0, 4000))),
                lastErrorClass: Option.some(Option.some("unknown")),
              },
            })
          )
          .pipe(Effect.ignore);
      });

      const noteFailure = Effect.fnUntraced(function* (
        row: LaunchRow,
        message: string
      ) {
        const data: NoticeEntryData = {
          reason: "launch_failed",
          text: message.slice(0, 4000),
        };

        yield* seam
          .write(row.input.threadId, {
            requestId: `cairn-launch-failed:${row.input.commandId}`,
            kind: NOTICE_ENTRY_KIND,
            data,
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("launch failure not written").pipe(
                Effect.annotateLogs({
                  event: "launch_notice_failed",
                  threadId: row.input.threadId,
                  cause: String(cause),
                })
              )
            )
          );
      });

      const cleanUp = Effect.fnUntraced(function* (
        row: LaunchRow,
        project: ProjectShell
      ) {
        if (!row.worktreeCreated || Option.isNone(row.worktreePath)) {
          return;
        }

        const worktreePath = row.worktreePath.value;

        const branch = row.branchCreated
          ? Option.orElse(
              yield* worktrees.currentBranch(worktreePath),
              () => row.branch
            )
          : Option.none<string>();

        yield* worktrees
          .remove(project.workspaceRoot, worktreePath, branch)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("launch cleanup failed").pipe(
                Effect.annotateLogs({
                  event: "launch_cleanup_failed",
                  threadId: row.input.threadId,
                  worktreePath,
                  cause: String(cause),
                })
              )
            )
          );
      });

      const renameBranch = Effect.fnUntraced(function* (
        projectId: ProjectId,
        threadId: ThreadId,
        worktreePath: string,
        oldBranch: string,
        message: string
      ) {
        const desired = yield* branchNames.generate(threadId, message);

        const renamed = yield* worktrees.renameBranch(
          worktreePath,
          oldBranch,
          desired
        );

        const sharing = (yield* threadRows.listByProject(projectId)).filter(
          (row) =>
            Option.isNone(row.deletedAt) &&
            Option.contains(row.shell.worktreePath, worktreePath) &&
            Option.contains(row.shell.branch, oldBranch)
        );

        yield* Effect.forEach(
          sharing,
          (row) =>
            Effect.gen(function* () {
              yield* sink.commitCommand(
                ThreadWorkspaceUpdate.make({
                  commandId: yield* sink.mintCommandId,
                  threadId: row.shell.id,
                  branch: Option.some(renamed),
                  worktreePath: row.shell.worktreePath,
                })
              );
            }),
          { discard: true }
        );

        yield* Effect.logInfo("thread branch renamed").pipe(
          Effect.annotateLogs({
            event: "thread_branch_renamed",
            threadId,
            from: oldBranch,
            to: renamed,
          })
        );
      });

      const nameThread = Effect.fnUntraced(function* (
        row: LaunchRow,
        placeholder: string
      ) {
        const title = yield* titles.generate(
          row.input.threadId,
          row.input.initialMessage.text
        );

        if (Option.isNone(title)) {
          return;
        }

        const current = yield* threadRows.get(row.input.threadId);

        if (
          Option.isNone(current) ||
          current.value.shell.title !== placeholder
        ) {
          return;
        }

        yield* sink.commitCommand(
          ThreadRename.make({
            commandId: derivedCommandId(row.input.commandId, "title"),
            threadId: row.input.threadId,
            title: title.value,
          })
        );
      });

      const forkNaming = <E>(key: string, work: Effect.Effect<void, E>) =>
        FiberMap.run(
          naming,
          key,
          work.pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logWarning("thread naming failed").pipe(
                    Effect.annotateLogs({
                      event: "thread_naming_failed",
                      key,
                      cause: String(cause),
                    })
                  )
            )
          ),
          { onlyIfMissing: true }
        );

      const prepareWorkspace = Effect.fnUntraced(function* (
        row: LaunchRow,
        project: ProjectShell
      ) {
        const { input } = row;
        const strategy = input.workspace;

        if (project.kind === "scratch") {
          const cwd = Option.isSome(row.cwd)
            ? row.cwd.value
            : yield* scratch
                .folderForThread(input.threadId, input.initialMessage.text)
                .pipe(Effect.mapError(stepFailed("workspace")));

          return { ...row, phase: "workspace" as const, cwd: Option.some(cwd) };
        }

        const root = project.workspaceRoot;

        return yield* Match.valueTags(strategy, {
          Root: (rootStrategy) =>
            Effect.gen(function* () {
              const branch = Option.isSome(rootStrategy.branch)
                ? rootStrategy.branch
                : yield* worktrees.currentBranch(root);

              return {
                ...row,
                phase: "workspace" as const,
                cwd: Option.some(root),
                branch,
              };
            }),
          ExistingWorktree: (existing) =>
            Effect.gen(function* () {
              const worktreePath = path.resolve(existing.worktreePath);

              if (!(yield* worktrees.isWorktreeOf(root, worktreePath))) {
                return yield* new LaunchStepFailed({
                  message: `${worktreePath} is not a worktree of ${project.title} (${root}). Pick one of its worktrees.`,
                  step: "workspace",
                });
              }

              const branch = Option.isSome(existing.branch)
                ? existing.branch
                : yield* worktrees.currentBranch(worktreePath);

              return {
                ...row,
                phase: "workspace" as const,
                cwd: Option.some(worktreePath),
                branch,
                worktreePath: Option.some(worktreePath),
              };
            }),
          Worktree: (fresh) =>
            Effect.gen(function* () {
              let planned = row;

              if (Option.isNone(row.branch)) {
                const branch = Option.isSome(fresh.branch)
                  ? fresh.branch.value
                  : yield* worktrees.temporaryBranchName(root);

                const worktreePath = worktreePathFor(
                  worktreesDir,
                  worktreeRepoKey(root),
                  branch
                );

                planned = {
                  ...row,
                  branch: Option.some(branch),
                  worktreePath: Option.some(worktreePath),
                  worktreeCreated: false,
                  branchCreated: false,
                };

                yield* launches.update(planned);
              }

              const made = yield* worktrees.create({
                repoRoot: root,
                worktreesDir,
                baseRef: fresh.baseRef,
                startFromOrigin: fresh.startFromOrigin,
                branch: Option.getOrElse(planned.branch, () => ""),
              });

              const minted = Option.isNone(fresh.branch);

              return {
                ...planned,
                phase: "workspace" as const,
                cwd: Option.some(made.worktreePath),
                worktreePath: Option.some(made.worktreePath),
                worktreeCreated:
                  planned.worktreeCreated || made.created || minted,
                branchCreated:
                  planned.branchCreated || made.branchCreated || minted,
              };
            }),
        }).pipe(
          Effect.catchTags({
            WorktreeError: (failure) =>
              Effect.fail(stepFailed("workspace")(failure)),
          })
        );
      });

      const releaseScratch = Effect.fnUntraced(function* (
        row: LaunchRow,
        project: ProjectShell
      ) {
        if (
          project.kind !== "scratch" ||
          row.phase === "ensured" ||
          Option.isNone(row.cwd)
        ) {
          return;
        }

        yield* scratch.releaseFolder(row.cwd.value).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("launch cleanup failed").pipe(
              Effect.annotateLogs({
                event: "launch_cleanup_failed",
                threadId: row.input.threadId,
                cause: String(cause),
              })
            )
          )
        );
      });

      const discardWorkspace = Effect.fnUntraced(function* (row: LaunchRow) {
        const project = yield* projects.get(row.input.projectId);

        if (Option.isNone(project)) {
          return;
        }

        yield* cleanUp(row, project.value.shell);
        yield* releaseScratch(row, project.value.shell);
      });

      const discardOrphan = Effect.fnUntraced(function* (row: LaunchRow) {
        const { input } = row;

        yield* discardWorkspace(row);
        yield* launches.remove(input.commandId);
        yield* Effect.logWarning("orphan launch discarded").pipe(
          Effect.annotateLogs({
            event: "launch_orphan_discarded",
            threadId: input.threadId,
          })
        );
      });

      const prepare = Effect.fnUntraced(function* (commandId: CommandId) {
        const found = yield* launches.get(commandId);

        if (Option.isNone(found)) {
          return;
        }

        let row = found.value;
        const { input } = row;

        if (Option.isNone(yield* threadRows.get(input.threadId))) {
          yield* discardOrphan(row);

          return;
        }

        const project = yield* projects.get(input.projectId);

        if (Option.isNone(project) || Option.isSome(project.value.deletedAt)) {
          yield* markFailed(
            row,
            `The project ${input.projectId} was removed before the thread started.`
          );
          yield* launches.remove(commandId);

          return;
        }

        const projectShell = project.value.shell;
        const { text } = input.initialMessage;

        let submitted = false;

        const attempt = Effect.gen(function* () {
          if (row.phase === "created") {
            row = yield* prepareWorkspace(row, projectShell);
            yield* launches.update(row);

            if (Option.isSome(row.branch) || Option.isSome(row.worktreePath)) {
              yield* commit(
                "workspace",
                ThreadWorkspaceUpdate.make({
                  commandId: derivedCommandId(commandId, "workspace"),
                  threadId: input.threadId,
                  branch: row.branch,
                  worktreePath: row.worktreePath,
                })
              );
            }

            const renameable =
              Predicate.isTagged(input.workspace, "Worktree") &&
              Option.isNone(input.workspace.branch) &&
              text.trim() !== "";

            if (
              renameable &&
              Option.isSome(row.branch) &&
              Option.isSome(row.worktreePath) &&
              isTemporaryWorktreeBranch(row.branch.value)
            ) {
              yield* forkNaming(
                `branch:${input.threadId}`,
                renameBranch(
                  input.projectId,
                  input.threadId,
                  row.worktreePath.value,
                  row.branch.value,
                  text
                )
              );
            }
          }

          if (row.phase === "workspace") {
            const cwd = Option.getOrElse(
              row.cwd,
              () => projectShell.workspaceRoot
            );

            yield* Effect.uninterruptible(
              Effect.gen(function* () {
                yield* seam
                  .ensureThread({
                    threadId: input.threadId,
                    projectId: input.projectId,
                    model: input.model,
                    thinkingLevel: input.thinkingLevel,
                    cwd,
                    instructions: Option.none(),
                    runtimeMode: input.runtimeMode,
                  })
                  .pipe(Effect.mapError(stepFailed("ensure")));

                row = { ...row, phase: "ensured" };
                yield* launches.update(row);
              })
            );
          }

          yield* commit(
            "release",
            ThreadActivityUpdate.make({
              commandId: derivedCommandId(commandId, "release"),
              threadId: input.threadId,
              patch: { ...emptyActivityPatch, activity: Option.some("idle") },
            })
          );

          const built = yield* turns
            .build(input.threadId, row.from, input.initialMessage)
            .pipe(Effect.mapError(stepFailed("message")));

          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const submission = yield* seam
                .submit(input.threadId, {
                  requestId: input.initialMessage.requestId,
                  content: built.content,
                  entry: built.entry,
                  whenBusy: "followUp",
                })
                .pipe(Effect.mapError(stepFailed("message")));

              submitted = true;

              yield* logTurnSubmitted(
                input.threadId,
                input.initialMessage,
                built,
                submission
              );
              yield* launches.remove(commandId);
            })
          );
          yield* Effect.logInfo("thread launched").pipe(
            Effect.annotateLogs({
              event: "thread_launched",
              threadId: input.threadId,
            })
          );
        });

        yield* attempt.pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) {
              return Effect.failCause(cause);
            }

            const message = Option.match(Cause.findErrorOption(cause), {
              onNone: () => "The launch failed inside the brain.",
              onSome: (error) => error.message,
            });

            if (submitted) {
              return Effect.logWarning(
                "thread launch failed after its turn was submitted"
              ).pipe(
                Effect.annotateLogs({
                  event: "thread_launch_failed_after_submit",
                  threadId: input.threadId,
                  cause: String(cause),
                }),
                Effect.andThen(
                  launches
                    .remove(commandId)
                    .pipe(Effect.retry(LAUNCH_ROW_REMOVE_RETRY), Effect.ignore)
                )
              );
            }

            return Effect.gen(function* () {
              yield* Effect.logWarning("thread launch failed").pipe(
                Effect.annotateLogs({
                  event: "thread_launch_failed",
                  threadId: input.threadId,
                  cause: String(cause),
                })
              );
              yield* FiberMap.remove(naming, `branch:${input.threadId}`);
              yield* cleanUp(row, projectShell);
              yield* releaseScratch(row, projectShell);
              yield* markFailed(row, message);

              if (row.phase === "ensured") {
                yield* noteFailure(row, message);
              }

              yield* launches.remove(commandId);
            });
          })
        );
      });

      const start = (commandId: CommandId, threadId: ThreadId) =>
        FiberMap.run(
          running,
          threadId,
          prepare(commandId).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logError("thread launch fiber failed").pipe(
                    Effect.annotateLogs({
                      event: "thread_launch_fiber_failed",
                      threadId,
                      cause: String(cause),
                    })
                  )
            ),
            Effect.withSpan("ThreadLaunch.prepare", {
              attributes: { threadId },
            })
          ),
          { onlyIfMissing: true }
        );

      const cancel = Effect.fn("ThreadLaunch.cancel")(function* (
        threadId: ThreadId
      ) {
        yield* awaitAdmission(threadId);
        yield* FiberMap.remove(running, threadId);

        const found = yield* launches.byThread(threadId);

        if (Option.isNone(found)) {
          return false;
        }

        const row = found.value;

        yield* FiberMap.remove(naming, `branch:${threadId}`);
        yield* discardWorkspace(row).pipe(
          Effect.catchTag("ShellStoreError", (failure) =>
            Effect.logWarning("launch cleanup failed").pipe(
              Effect.annotateLogs({
                event: "launch_cleanup_failed",
                threadId,
                cause: failure.message,
              })
            )
          )
        );
        yield* markFailed(row, STOPPED_BEFORE_START);

        if (row.phase === "ensured") {
          yield* noteFailure(row, STOPPED_BEFORE_START);
        }

        yield* launches.remove(row.input.commandId);
        yield* Effect.logInfo("thread launch stopped").pipe(
          Effect.annotateLogs({
            event: "thread_launch_stopped",
            threadId,
            phase: row.phase,
          })
        );

        return true;
      });

      const replacedBy = Effect.fnUntraced(function* (
        input: ThreadLaunchInput
      ) {
        const project = yield* projects.get(input.projectId);

        const marked = Option.flatMap(
          project,
          (row) => row.shell.projectThreadId
        );

        if (
          Option.isNone(marked) ||
          marked.value === input.threadId ||
          input.replaces !== marked.value
        ) {
          return Option.none<ThreadId>();
        }

        const row = yield* threadRows.get(marked.value);

        return Option.isSome(row) && isLiveThread(row.value)
          ? marked
          : Option.none<ThreadId>();
      });

      const stopReplaced = (input: ThreadLaunchInput) =>
        Effect.gen(function* () {
          const replaced = yield* replacedBy(input);

          if (Option.isNone(replaced)) {
            return;
          }

          const threadId = replaced.value;

          if (yield* cancel(threadId)) {
            return;
          }

          yield* seam.stop(threadId, {
            clearQueue: true,
            subagents: "stop",
          });
          yield* Effect.logInfo("replaced project thread stopped").pipe(
            Effect.annotateLogs({
              event: "project_thread_replaced",
              threadId,
              by: input.threadId,
            })
          );
        }).pipe(
          Effect.catchTag("HarnessError", (failure) =>
            failure.reason === "thread_not_found"
              ? Effect.void
              : Effect.fail(failure)
          ),
          Effect.tapError((failure) =>
            Effect.logWarning("replaced project thread not stopped").pipe(
              Effect.annotateLogs({
                event: "project_thread_replace_stop_failed",
                by: input.threadId,
                reason: failure.message,
              })
            )
          ),
          Effect.ignore
        );

      const launch = Effect.fn("ThreadLaunch.launch")(function* (
        input: ThreadLaunchInput,
        from: string
      ) {
        const pending = yield* launches
          .get(input.commandId)
          .pipe(Effect.mapError(unavailable));

        if (Option.isSome(pending)) {
          yield* awaitAdmission(input.threadId);

          const thread = yield* threadRows
            .get(input.threadId)
            .pipe(Effect.mapError(unavailable));

          if (Option.isSome(thread)) {
            yield* start(input.commandId, input.threadId);
          }

          return { threadId: input.threadId, resumed: true };
        }

        const receipt = yield* receipts
          .find(input.commandId)
          .pipe(Effect.mapError(unavailable));

        if (Option.isSome(receipt)) {
          if (receipt.value.aggregateId !== input.threadId) {
            return yield* new LaunchError({
              message: `Command ${input.commandId} already launched another thread. Mint a new command id.`,
              reason: "invalid_input",
              field: Option.some("commandId"),
            });
          }

          if (Option.isSome(receipt.value.rejection)) {
            return yield* refused(receipt.value.rejection.value);
          }

          return { threadId: input.threadId, resumed: true };
        }

        const existing = yield* threadRows
          .get(input.threadId)
          .pipe(Effect.mapError(unavailable));

        if (Option.isSome(existing)) {
          return yield* new LaunchError({
            message: `Thread ${input.threadId} already exists. Open it, or launch with a new thread id.`,
            reason: "thread_exists",
            field: Option.some("threadId"),
          });
        }

        const project = yield* projects
          .get(input.projectId)
          .pipe(Effect.mapError(unavailable));

        if (Option.isNone(project) || Option.isSome(project.value.deletedAt)) {
          return yield* new LaunchError({
            message: `Project ${input.projectId} does not exist. Pick another project.`,
            reason: "project_not_found",
            field: Option.some("projectId"),
          });
        }

        if (
          project.value.shell.kind === "scratch" &&
          !Predicate.isTagged(input.workspace, "Root")
        ) {
          return yield* new LaunchError({
            message:
              "A thread without a project runs in its own folder, not a worktree. Launch it in the project root.",
            reason: "invalid_input",
            field: Option.some("workspace"),
          });
        }

        const scratchProject = project.value.shell.kind === "scratch";

        if (scratchProject && input.replaces !== undefined) {
          return yield* new LaunchError({
            message:
              "A scratch thread replaces nothing: the scratch project has no project thread. Launch it without `replaces`.",
            reason: "invalid_input",
            field: Option.some("replaces"),
          });
        }

        if (
          Predicate.isTagged(input.workspace, "Worktree") &&
          !(yield* worktrees.isRepository(project.value.shell.workspaceRoot))
        ) {
          return yield* new LaunchError({
            message: `${project.value.shell.workspaceRoot} is not a git repository, so it cannot have worktrees. Launch in the project root.`,
            reason: "invalid_input",
            field: Option.some("workspace"),
          });
        }

        yield* turns.check(input.threadId, from, input.initialMessage);

        const inserted = yield* admitting(
          input.threadId,
          Effect.gen(function* () {
            const recorded = yield* launches
              .insert(input, from)
              .pipe(Effect.mapError(unavailable));

            const title = Option.getOrElse(input.title, () =>
              placeholderTitle(input.initialMessage.text)
            );

            const thread = ThreadCreate.make({
              commandId: input.commandId,
              threadId: input.threadId,
              projectId: input.projectId,
              title,
              provider: input.model.provider,
              modelId: input.model.modelId,
              thinkingLevel: input.thinkingLevel,
              runtimeMode: input.runtimeMode,
              branch: Option.none(),
              worktreePath: Option.none(),
            });

            const create = scratchProject
              ? thread
              : ThreadCreate.make({
                  ...thread,
                  projectThread: {
                    replaces: Option.fromUndefinedOr(input.replaces),
                  },
                });

            if (!scratchProject) {
              yield* stopReplaced(input);
            }

            yield* sink.commitCommand(create).pipe(
              Effect.mapError((failure) =>
                Predicate.isTagged(failure, "ShellStoreError")
                  ? unavailable(failure)
                  : refused(failure)
              ),
              Effect.tapError(() =>
                recorded
                  ? launches.remove(input.commandId).pipe(Effect.ignore)
                  : Effect.void
              )
            );

            yield* sink
              .commitCommand(
                ThreadActivityUpdate.make({
                  commandId: derivedCommandId(input.commandId, "preparing"),
                  threadId: input.threadId,
                  patch: {
                    ...emptyActivityPatch,
                    activity: Option.some("preparing"),
                  },
                })
              )
              .pipe(Effect.mapError(unavailable));

            if (
              Option.isNone(input.title) &&
              input.initialMessage.text.trim() !== ""
            ) {
              const row = yield* launches
                .get(input.commandId)
                .pipe(Effect.mapError(unavailable));

              if (Option.isSome(row)) {
                yield* forkNaming(
                  `title:${input.threadId}`,
                  nameThread(row.value, title)
                );
              }
            }

            yield* start(input.commandId, input.threadId);

            return recorded;
          })
        ).pipe(Effect.uninterruptible);

        return { threadId: input.threadId, resumed: !inserted };
      });

      const resumePending = Effect.gen(function* () {
        const pending = yield* launches.listPending;

        yield* Effect.forEach(
          pending,
          (row) => start(row.input.commandId, row.input.threadId),
          { discard: true }
        );
        yield* Effect.logInfo("pending launches resumed").pipe(
          Effect.annotateLogs({
            event: "launches_resumed",
            count: pending.length,
          })
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("pending launches not resumed").pipe(
            Effect.annotateLogs({
              event: "launches_resume_failed",
              cause: String(cause),
            })
          )
        ),
        Effect.withSpan("ThreadLaunch.resumePending")
      );

      const settled = Effect.fn("ThreadLaunch.settled")(function* (
        threadId: ThreadId
      ) {
        yield* awaitKey(running, threadId);
        yield* awaitKey(naming, `title:${threadId}`);
        yield* awaitKey(naming, `branch:${threadId}`);
      });

      const follow = Effect.fn("ThreadLaunch.follow")(function* (
        threadId: ThreadId
      ) {
        const admitted = yield* awaitAdmission(threadId);
        const fiber = yield* FiberMap.get(running, threadId);

        if (Option.isSome(fiber)) {
          yield* Fiber.await(fiber.value);
        }

        return admitted || Option.isSome(fiber);
      });

      return ThreadLaunch.of({
        launch,
        resumePending,
        settled,
        follow,
        cancel,
      });
    })
  );
}
