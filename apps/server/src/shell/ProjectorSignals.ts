import type { ThreadId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Context, Layer, Option, Stream } from "effect";

export interface ProjectorSignal {
  readonly threadId: ThreadId;
  readonly patch: {
    readonly waitingFor: Option.Option<ThreadShell["waitingFor"]>;
    readonly usageLimitResetAt: Option.Option<ThreadShell["usageLimitResetAt"]>;
  };
}

export class ProjectorSignals extends Context.Service<
  ProjectorSignals,
  {
    readonly signals: Stream.Stream<ProjectorSignal>;
  }
>()("cairn/server/shell/ProjectorSignals") {
  static readonly layer = Layer.succeed(
    ProjectorSignals,
    ProjectorSignals.of({ signals: Stream.empty })
  );

  static readonly layerTest = (signals: ReadonlyArray<ProjectorSignal>) =>
    Layer.succeed(
      ProjectorSignals,
      ProjectorSignals.of({ signals: Stream.fromIterable(signals) })
    );

  static readonly waiting = (
    threadId: ThreadId,
    waitingFor: ThreadShell["waitingFor"]
  ): ProjectorSignal => ({
    threadId,
    patch: {
      waitingFor: Option.some(waitingFor),
      usageLimitResetAt: Option.none(),
    },
  });
}
