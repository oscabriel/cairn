import { Internal, NotFound, Unavailable } from "@cairn/protocol/Errors";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Layer, Option } from "effect";

import { publicText } from "../rpc/PublicText.ts";
import type { ArtifactsError } from "./Artifacts.ts";
import { Artifacts } from "./Artifacts.ts";
import { ReachLister } from "./ReachLister.ts";

const internal = (event: string, what: string) => (failure: ArtifactsError) =>
  Effect.logError(`${what} failed`).pipe(
    Effect.annotateLogs({ event, error: failure.message }),
    Effect.andThen(
      Effect.fail(
        new Internal({
          message: `${what} failed. Retry, and check the brain's log (${event}) if it repeats.`,
        })
      )
    )
  );

export const ReachListHandler = CairnRpcs.toLayerHandler(
  "reach.list",
  ReachLister.useSync(
    (lister) => (input) =>
      lister.list(input.threadId).pipe(
        Effect.catchTags({
          ArtifactsError: internal(
            "reach_list_failed",
            "Listing artifacts and portals"
          ),
        })
      )
  )
);

export const ArtifactRevokeHandler = CairnRpcs.toLayerHandler(
  "artifact.revoke",
  Artifacts.useSync(
    (artifacts) => (input) =>
      artifacts.revoke(input.artifactId, Option.none()).pipe(
        Effect.asVoid,
        Effect.catchTags({
          ArtifactNotFound: (missing) =>
            Effect.fail(
              new NotFound({
                message: publicText(missing.message),
                resource: "artifact",
                id: input.artifactId,
              })
            ),
          PorchError: (failure) =>
            Effect.fail(
              new Unavailable({ message: publicText(failure.message) })
            ),
          ArtifactsError: internal(
            "artifact_revoke_failed",
            "Revoking the artifact"
          ),
        })
      )
  )
);

export const ReachHandlers = Layer.mergeAll(
  ReachListHandler,
  ArtifactRevokeHandler
);
