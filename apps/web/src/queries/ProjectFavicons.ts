import type { BrainId, ProjectId } from "@cairn/domain/Ids";
import { Cache, Context, Duration, Effect, Exit, Layer, Option } from "effect";

import { BrainAccess } from "./BrainAccess.ts";
import { BrainHttp } from "./BrainHttp.ts";
import type { BrainRequestFailed } from "./BrainHttp.ts";

export interface FaviconKey {
  readonly brainId: BrainId;
  readonly projectId: ProjectId;
}

const PAGE_LIFE_CAPACITY = Number.MAX_SAFE_INTEGER;

const answeredWithout = (failed: BrainRequestFailed) =>
  failed.reason === "refused" ||
  failed.reason === "forbidden" ||
  failed.reason === "malformed";

export class ProjectFavicons extends Context.Service<
  ProjectFavicons,
  {
    urlOf(key: FaviconKey): Effect.Effect<Option.Option<string>>;
  }
>()("cairn/web/queries/ProjectFavicons") {
  static readonly layer = Layer.effect(
    ProjectFavicons,
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      const lookup = Effect.fn("ProjectFavicons.lookup")(function* (
        key: FaviconKey
      ) {
        const target = yield* access.targetOf(key.brainId);

        return yield* http.fetchProjectFavicon(target, key.projectId).pipe(
          Effect.map((image) =>
            Option.some(
              URL.createObjectURL(
                new Blob([image.bytes], { type: image.mimeType })
              )
            )
          ),
          Effect.catchTag("BrainRequestFailed", (failed) =>
            answeredWithout(failed) ? Effect.succeedNone : Effect.fail(failed)
          )
        );
      });

      const cache = yield* Cache.makeWith(lookup, {
        capacity: PAGE_LIFE_CAPACITY,
        timeToLive: (exit) =>
          Exit.isSuccess(exit) ? Duration.infinity : Duration.zero,
      });

      return ProjectFavicons.of({
        urlOf: (key) =>
          Cache.get(cache, key).pipe(
            Effect.catchTags({
              BrainUnavailable: () => Effect.succeedNone,
              BrainRequestFailed: () => Effect.succeedNone,
            })
          ),
      });
    })
  );
}
