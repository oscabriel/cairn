import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { DoneWhenPort } from "@cairn/domain/Ports";
import type { DoneWhenCheck, DoneWhenRequest } from "@cairn/domain/Ports";
import { DisplayText } from "@cairn/domain/Types";
import type { Permissions } from "@cairn/domain/Types";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { sanitizedEnvironment } from "@cairn/harness/tools/CodingTools";
import { modeOutcome } from "@cairn/harness/tools/ToolAction";
import type { GateOutcome } from "@cairn/harness/tools/ToolAction";
import { Context, Duration, Effect, Layer, Option, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { DomainAccess } from "../model/DomainAccess.ts";
import { PeerPlacements } from "./PeerDelegationPortLive.ts";
import { ProjectRoots } from "./ProjectRoots.ts";

export const DONE_WHEN_TIMEOUT = Duration.minutes(5);

export const DONE_WHEN_DETAIL_CHARS = 2000;

export const DONE_WHEN_FORCE_KILL_AFTER = Duration.seconds(5);

export class DoneWhenCommands extends Context.Reference<
  (threadId: ThreadId) => Effect.Effect<Option.Option<string>>
>("cairn/server/ports/DoneWhenCommands", {
  defaultValue: () => () => Effect.succeedNone,
}) {}

export class DoneWhenTimeout extends Context.Reference<Duration.Duration>(
  "cairn/server/ports/DoneWhenTimeout",
  { defaultValue: () => DONE_WHEN_TIMEOUT }
) {}

export const tailOf = (text: string): Option.Option<DisplayText> => {
  const trimmed = text.trim();

  return trimmed.length === 0
    ? Option.none()
    : Option.some(DisplayText.make(trimmed.slice(-DONE_WHEN_DETAIL_CHARS)));
};

const HELD_TEXT: Readonly<Record<GateOutcome, Option.Option<string>>> = {
  allowed: Option.none(),
  ask: Option.some(
    "The subagent's permission mode asks before a command runs, so Cairn did not run the check."
  ),
  refused: Option.some(
    "The subagent is read only and runs no commands, so Cairn did not run the check."
  ),
};

export const heldByMode = (
  thread: Option.Option<{ readonly permissions: Permissions }>
): Option.Option<DoneWhenCheck> =>
  Option.map(
    Option.flatMap(
      thread,
      (found) => HELD_TEXT[modeOutcome(found.permissions.mode, "execute")]
    ),
    (text): DoneWhenCheck => ({
      status: "not_run",
      detail: Option.some(DisplayText.make(text)),
    })
  );

export const DoneWhenPortLive = Layer.effect(
  DoneWhenPort,
  Effect.gen(function* () {
    const commands = yield* DoneWhenCommands;
    const timeout = yield* DoneWhenTimeout;
    const access = yield* DomainAccess;
    const roots = yield* ProjectRoots;
    const placements = yield* PeerPlacements;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const threadOf = (threadId: ThreadId) =>
      access
        .run(
          Effect.gen(function* () {
            const view = yield* ThreadIndexView;

            return yield* view.get(Thread.ref(threadId));
          })
        )
        .pipe(
          Effect.map(
            Option.flatMap((state) =>
              state._tag === "Thread" ? Option.some(state) : Option.none()
            )
          ),
          Effect.orElseSucceed(() => Option.none())
        );

    const cwdOf = Effect.fn("DoneWhenPort.cwdOf")(function* (
      request: DoneWhenRequest,
      thread: Option.Option<{ readonly projectId: ProjectId }>
    ) {
      const { workspace } = request;

      if (workspace._tag !== "ProjectCheckout") {
        return workspace.path;
      }

      return Option.isSome(thread)
        ? yield* roots.lookup(thread.value.projectId)
        : Option.none<string>();
    });

    const runCheck = Effect.fn("DoneWhenPort.runCheck")(function* (
      command: string,
      cwd: string
    ) {
      const handle = yield* spawner.spawn(
        ChildProcess.make("bash", ["-c", command], {
          cwd,
          env: sanitizedEnvironment(process.env),
          extendEnv: false,
          stdin: "ignore",
          forceKillAfter: DONE_WHEN_FORCE_KILL_AFTER,
        })
      );
      const output = yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.mkString
      );
      const exitCode = yield* handle.exitCode;

      return {
        status: Number(exitCode) === 0 ? "met" : "not_met",
        detail: tailOf(output),
      } satisfies DoneWhenCheck;
    }, Effect.scoped);

    const check = (request: DoneWhenRequest) =>
      Effect.gen(function* () {
        const remote = yield* placements.remoteCheck(
          request.threadId,
          request.runId
        );

        if (Option.isSome(remote)) {
          return remote.value;
        }

        const command = Option.isSome(request.command)
          ? request.command
          : yield* commands(request.threadId);

        if (Option.isNone(command)) {
          return Option.none<DoneWhenCheck>();
        }

        const thread = yield* threadOf(request.threadId);

        const held = heldByMode(thread);

        if (Option.isSome(held)) {
          return held;
        }

        const cwd = yield* cwdOf(request, thread);

        if (Option.isNone(cwd)) {
          return Option.some<DoneWhenCheck>({
            status: "not_run",
            detail: Option.some(
              DisplayText.make("The workspace has no directory to run in.")
            ),
          });
        }

        const outcome = yield* runCheck(command.value, cwd.value).pipe(
          Effect.timeoutOption(timeout)
        );

        return Option.some<DoneWhenCheck>(
          Option.getOrElse(outcome, () => ({
            status: "not_run",
            detail: Option.some(
              DisplayText.make(
                `The check ran past ${Duration.format(timeout)} and was stopped.`
              )
            ),
          }))
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("the done_when check could not run", cause).pipe(
            Effect.as(
              Option.some<DoneWhenCheck>({
                status: "not_run",
                detail: Option.some(
                  DisplayText.make("The check could not start.")
                ),
              })
            )
          )
        )
      );

    return DoneWhenPort.of({ check });
  })
);
