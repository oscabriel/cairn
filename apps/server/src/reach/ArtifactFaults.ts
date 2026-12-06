import { Context, Effect, FileSystem, Layer, Option, Schema } from "effect";

export const ArtifactStep = Schema.Literals([
  "stage",
  "claim",
  "porch",
  "publish",
  "remove",
]);

export type ArtifactStep = typeof ArtifactStep.Type;

export interface ArtifactFaultHooks {
  after(step: ArtifactStep): Effect.Effect<void>;
}

export const ArtifactFaults = Context.Reference<ArtifactFaultHooks>(
  "cairn/server/reach/ArtifactFaults",
  { defaultValue: () => ({ after: () => Effect.void }) }
);

const decodeStep = Schema.decodeUnknownOption(ArtifactStep);

export const artifactFaultStep = (spec: string): Option.Option<ArtifactStep> =>
  spec.startsWith("artifact:after-")
    ? decodeStep(spec.slice("artifact:after-".length))
    : Option.none();

export const judgeArtifactFaults = (spec: string, marker: string) =>
  Layer.effect(
    ArtifactFaults,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      return Option.match(artifactFaultStep(spec), {
        onNone: (): ArtifactFaultHooks => ({ after: () => Effect.void }),
        onSome: (target): ArtifactFaultHooks => ({
          after: (step) =>
            Effect.gen(function* () {
              if (
                step !== target ||
                (yield* fs
                  .exists(marker)
                  .pipe(Effect.orElseSucceed(() => true)))
              ) {
                return;
              }

              yield* fs.writeFileString(marker, step).pipe(Effect.ignore);
              yield* Effect.logWarning("judge fault fired").pipe(
                Effect.annotateLogs({ event: "judge_fault", fault: spec })
              );
              yield* Effect.sync(() => {
                process.kill(process.pid, "SIGKILL");
              });
            }),
        }),
      });
    })
  );
