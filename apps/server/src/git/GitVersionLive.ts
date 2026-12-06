import { Effect, Layer } from "effect";

import { GitVersion } from "../brain/GitVersion.ts";
import { Git } from "./Git.ts";

export const GitVersionLive = Layer.effect(
  GitVersion,
  Effect.gen(function* () {
    const git = yield* Git;

    const line = yield* git
      .run("CodingTools.gitVersion", ".", ["version"])
      .pipe(
        Effect.map((result) => result.stdout),
        Effect.catchTag("GitError", (failure) =>
          Effect.succeed(failure.message)
        )
      );

    return GitVersion.of({ line });
  })
).pipe(Layer.provide(Git.layer));
