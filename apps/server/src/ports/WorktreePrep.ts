import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { DisplayText } from "@cairn/domain/Types";
import { sanitizedEnvironment } from "@cairn/harness/tools/CodingTools";
import {
  Context,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { tailOf } from "./DoneWhenPortLive.ts";

export const WORKTREE_SETUP_SCRIPT = path.join(".cairn", "worktree-setup");

export const WORKTREE_SETUP_TIMEOUT = Duration.minutes(10);

const KEPT_OUTPUT_CHARS = 8000;

export class WorktreeSetupTimeout extends Context.Reference<Duration.Duration>(
  "cairn/server/ports/WorktreeSetupTimeout",
  { defaultValue: () => WORKTREE_SETUP_TIMEOUT }
) {}

export const WorktreePrepStage = Schema.Literals(["submodules", "setup"]);

export class WorktreePrepFailed extends Schema.TaggedError<WorktreePrepFailed>()(
  "WorktreePrepFailed",
  {
    stage: WorktreePrepStage,
    detail: DisplayText,
    retryable: Schema.Boolean,
  }
) {}

export interface WorktreePrepRequest {
  readonly threadId: ThreadId;
  readonly root: string;
  readonly target: string;
  readonly timeout: Duration.Duration;
}

const withTail = (headline: string, output: string): DisplayText =>
  DisplayText.make(
    Option.match(tailOf(output), {
      onNone: () => headline,
      onSome: (tail) => `${headline}\n${tail}`,
    })
  );

const prepLine = (
  event: string,
  request: WorktreePrepRequest,
  annotations: Readonly<Record<string, string | number>> = {}
) =>
  Effect.logInfo(event).pipe(
    Effect.annotateLogs({
      event,
      threadId: request.threadId,
      path: request.target,
      ...annotations,
    })
  );

const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

const FORCE_KILL_AFTER = Duration.seconds(3);

const OUTPUT_GRACE = Duration.seconds(1);

interface PrepStep {
  readonly stage: typeof WorktreePrepStage.Type;
  readonly name: string;
  readonly command: ChildProcess.Command;
  readonly retryable: boolean;
}

const runStep = Effect.fn("WorktreePrep.runStep")(function* (
  step: PrepStep,
  timeout: Duration.Duration
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const failed = (headline: string, output: string) =>
    new WorktreePrepFailed({
      stage: step.stage,
      detail: withTail(headline, output),
      retryable: step.retryable,
    });
  const output = yield* Ref.make("");
  const handle = yield* spawner
    .spawn(step.command)
    .pipe(
      Effect.mapError((cause) =>
        failed(`${step.name} could not start: ${cause.message}`, "")
      )
    );
  const drained = yield* handle.all.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      Ref.update(output, (kept) => `${kept}${chunk}`.slice(-KEPT_OUTPUT_CHARS))
    ),
    Effect.forkScoped
  );
  const status = yield* handle.exitStatus.pipe(
    Effect.timeoutOption(timeout),
    Effect.mapError((cause) =>
      failed(`${step.name} ended with no readable status: ${cause.message}`, "")
    )
  );

  if (Option.isNone(status)) {
    return yield* failed(
      `${step.name} ran past ${Duration.format(timeout)} and was stopped.`,
      yield* Ref.get(output)
    );
  }

  yield* Fiber.await(drained).pipe(Effect.timeoutOption(OUTPUT_GRACE));
  const text = yield* Ref.get(output);

  if (status.value._tag === "Signaled") {
    return yield* failed(
      `${step.name} was killed by ${status.value.signal}.`,
      text
    );
  }

  if (status.value.code !== 0) {
    return yield* failed(
      `${step.name} exited with code ${String(status.value.code)}.`,
      text
    );
  }

  return Number(status.value.code);
}, Effect.scoped);

const initSubmodules = Effect.fn("WorktreePrep.initSubmodules")(function* (
  request: WorktreePrepRequest
) {
  const fs = yield* FileSystem.FileSystem;
  const gitmodules = path.join(request.target, ".gitmodules");
  const declared = yield* fs.exists(gitmodules).pipe(
    Effect.mapError(
      (cause) =>
        new WorktreePrepFailed({
          stage: "submodules",
          detail: DisplayText.make(
            `${gitmodules} could not be read: ${cause.message}`
          ),
          retryable: true,
        })
    )
  );

  if (declared) {
    yield* runStep(
      {
        stage: "submodules",
        name: "git submodule update",
        command: ChildProcess.make(
          "git",
          ["submodule", "update", "--init", "--recursive"],
          {
            cwd: request.target,
            env: GIT_ENV,
            extendEnv: true,
            stdin: "ignore",
            forceKillAfter: FORCE_KILL_AFTER,
          }
        ),
        retryable: true,
      },
      request.timeout
    );
    yield* prepLine("worktree.submodules_ready", request);
  }
});

const EXECUTE_BITS = [0o100, 0o10, 0o1];

const isExecutable = (mode: number): boolean =>
  EXECUTE_BITS.some((bit) => Math.floor(mode / bit) % 2 === 1);

const runnableScript = Effect.fn("WorktreePrep.runnableScript")(function* (
  request: WorktreePrepRequest
) {
  const fs = yield* FileSystem.FileSystem;
  const script = path.join(request.root, WORKTREE_SETUP_SCRIPT);
  const info = yield* fs.stat(script).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    Effect.mapError(
      (cause) =>
        new WorktreePrepFailed({
          stage: "setup",
          detail: DisplayText.make(
            `The worktree setup script ${script} could not be read: ${cause.message}`
          ),
          retryable: false,
        })
    )
  );

  if (Option.isNone(info) || info.value.type !== "File") {
    return Option.none<string>();
  }

  if (!isExecutable(info.value.mode)) {
    yield* prepLine("worktree.setup_skipped", request, {
      reason: "not_executable",
    });

    return Option.none<string>();
  }

  return Option.some(script);
});

const runScript = (request: WorktreePrepRequest, script: string) =>
  runStep(
    {
      stage: "setup",
      name: "The worktree setup script",
      command: ChildProcess.make(script, [], {
        cwd: request.target,
        env: {
          ...sanitizedEnvironment(process.env),
          CAIRN_WORKTREE: request.target,
          CAIRN_PROJECT_ROOT: request.root,
        },
        extendEnv: false,
        stdin: "ignore",
        forceKillAfter: FORCE_KILL_AFTER,
      }),
      retryable: false,
    },
    request.timeout
  );

const runSetup = Effect.fn("WorktreePrep.runSetup")(function* (
  request: WorktreePrepRequest
) {
  const script = yield* runnableScript(request);

  if (Option.isSome(script)) {
    yield* prepLine("worktree.setup_started", request);
    const exitCode = yield* runScript(request, script.value);
    yield* prepLine("worktree.setup_finished", request, { exitCode });
  }
});

export const prepareWorktreeCheckout = Effect.fn(
  "WorktreePrep.prepareWorktreeCheckout"
)(
  function* (request: WorktreePrepRequest) {
    yield* initSubmodules(request);
    yield* runSetup(request);
  },
  (effect, request) =>
    effect.pipe(
      Effect.tapError((failure) =>
        Effect.logWarning("worktree.prep_failed").pipe(
          Effect.annotateLogs({
            event: "worktree.prep_failed",
            threadId: request.threadId,
            path: request.target,
            stage: failure.stage,
            detail: failure.detail,
          })
        )
      )
    )
);
