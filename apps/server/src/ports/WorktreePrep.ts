import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { DisplayText } from "@cairn/domain/Types";
import { sanitizedEnvironment } from "@cairn/harness/tools/CodingTools";
import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { tailOf } from "./DoneWhenPortLive.ts";
import { gitAsUser, gitOk } from "./Git.ts";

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

const updateSubmodules = Effect.fn("WorktreePrep.updateSubmodules")(function* (
  request: WorktreePrepRequest
) {
  const updated = yield* gitAsUser(request.target, [
    "submodule",
    "update",
    "--init",
    "--recursive",
  ]).pipe(
    Effect.timeoutOption(request.timeout),
    Effect.mapError(
      (cause) =>
        new WorktreePrepFailed({
          stage: "submodules",
          detail: DisplayText.make(
            `git submodule update could not start: ${cause.message}`
          ),
          retryable: true,
        })
    )
  );

  if (Option.isNone(updated)) {
    return yield* new WorktreePrepFailed({
      stage: "submodules",
      detail: DisplayText.make(
        `git submodule update ran past ${Duration.format(request.timeout)} and was stopped.`
      ),
      retryable: true,
    });
  }

  if (!gitOk(updated.value)) {
    return yield* new WorktreePrepFailed({
      stage: "submodules",
      detail: withTail(
        `git submodule update exited with code ${String(updated.value.exitCode)}.`,
        updated.value.stderr
      ),
      retryable: true,
    });
  }

  return updated.value;
});

const initSubmodules = Effect.fn("WorktreePrep.initSubmodules")(function* (
  request: WorktreePrepRequest
) {
  const fs = yield* FileSystem.FileSystem;
  const declared = yield* fs
    .exists(path.join(request.target, ".gitmodules"))
    .pipe(Effect.orElseSucceed(() => false));

  if (declared) {
    yield* updateSubmodules(request);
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
  const info = yield* fs.stat(script).pipe(Effect.option);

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

const runScript = Effect.fn("WorktreePrep.runScript")(
  function* (request: WorktreePrepRequest, script: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* Ref.make("");
    const handle = yield* spawner.spawn(
      ChildProcess.make(script, [], {
        cwd: request.target,
        env: {
          ...sanitizedEnvironment(process.env),
          CAIRN_WORKTREE: request.target,
          CAIRN_PROJECT_ROOT: request.root,
        },
        extendEnv: false,
        stdin: "ignore",
      })
    );
    const finished = yield* Effect.gen(function* () {
      yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Ref.update(output, (kept) =>
            `${kept}${chunk}`.slice(-KEPT_OUTPUT_CHARS)
          )
        )
      );

      return Number(yield* handle.exitCode);
    }).pipe(Effect.timeoutOption(request.timeout));
    const text = yield* Ref.get(output);

    if (Option.isNone(finished)) {
      return yield* new WorktreePrepFailed({
        stage: "setup",
        detail: withTail(
          `The worktree setup script ran past ${Duration.format(request.timeout)} and was stopped.`,
          text
        ),
        retryable: false,
      });
    }

    if (finished.value !== 0) {
      return yield* new WorktreePrepFailed({
        stage: "setup",
        detail: withTail(
          `The worktree setup script exited with code ${String(finished.value)}.`,
          text
        ),
        retryable: false,
      });
    }

    return finished.value;
  },
  Effect.scoped,
  Effect.catchTag("PlatformError", (cause) =>
    Effect.fail(
      new WorktreePrepFailed({
        stage: "setup",
        detail: DisplayText.make(
          `The worktree setup script could not start: ${cause.message}`
        ),
        retryable: false,
      })
    )
  )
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

export const prepareWorktreeCheckout = Effect.fn("WorktreePrep.prepare")(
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
