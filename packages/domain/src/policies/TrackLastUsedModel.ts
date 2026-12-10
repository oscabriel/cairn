import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { RecordLastUsedModel, Settings } from "../aggregates/Settings.ts";
import { LaunchRequested, ModelChanged, Thread } from "../aggregates/Thread.ts";
import type { ModelSpec } from "../Types.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class TrackLastUsedModel extends Domain.Policy(
  "TrackLastUsedModel",
  { from: Thread, on: [LaunchRequested, ModelChanged] },
  {
    description:
      "Remember the model the user last chose as this brain's last used model: the model a top-level thread launches on, and the model any thread of this brain's own changes to. A subagent's or workflow node's launch and a thread a peer brain started leave it as it is.",
  }
) {}

export const TrackLastUsedModelLive = TrackLastUsedModel.toLayer(
  Effect.gen(function* () {
    const settings = yield* Settings;
    const threads = yield* Thread;

    const record = (model: ModelSpec) =>
      settings.send(new RecordLastUsedModel({ model })).pipe(Effect.asVoid);

    return Effect.fn("TrackLastUsedModel.handle")(function* ({
      source,
      event,
    }) {
      if (event._tag === "LaunchRequested") {
        if (
          Option.isSome(event.model) &&
          Option.isNone(event.lineage) &&
          Option.isNone(event.origin)
        ) {
          yield* record(event.model.value);
        }

        return;
      }

      if (Option.isNone(event.model)) {
        return;
      }

      const thread = yield* threads.get(source).pipe(Effect.orDie);

      if (thread._tag === "Thread" && Option.isNone(thread.origin)) {
        yield* record(event.model.value);
      }
    });
  }),
  { retry: policyRetry }
);
