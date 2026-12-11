import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { Settings } from "../aggregates/Settings.ts";
import {
  awaitsFirstTitle,
  RecordGeneratedTitle,
  RunStarted,
  Thread,
  TitleRegenerationRequested,
} from "../aggregates/Thread.ts";
import type { TitleBasis } from "../aggregates/Thread.ts";
import { BRAIN_KEY } from "../Ids.ts";
import { TitlePort } from "../Ports.ts";
import { skipBecause } from "../Skip.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class GenerateThreadTitle extends Domain.Policy(
  "GenerateThreadTitle",
  { from: Thread, on: [RunStarted, TitleRegenerationRequested] },
  {
    description:
      "Name a top-level thread from its first message with the title model when a run of it starts while it has no title or only the one it launched with, and name any thread again from its conversation when the user asks to regenerate its title. The title is recorded only if the thread's title has not changed since the request was read, so a rename in between wins, and a first title never replaces one the user set.",
  }
) {}

export const GenerateThreadTitleLive = GenerateThreadTitle.toLayer(
  Effect.gen(function* () {
    const port = yield* TitlePort;
    const threads = yield* Thread;
    const settings = yield* Settings;

    return Effect.fn("GenerateThreadTitle.handle")(function* ({
      source,
      event,
    }) {
      const thread = yield* threads.get(source);

      if (thread._tag !== "Thread" || thread.archived) {
        return;
      }

      const basis: TitleBasis =
        event._tag === "RunStarted" ? "first_message" : "conversation";

      if (basis === "first_message" && !awaitsFirstTitle(thread)) {
        return;
      }

      const standing = yield* settings.get(BRAIN_KEY);
      const title = yield* port.generate({
        threadId: source.id,
        basis,
        model: standing.titleModel,
      });

      if (Option.isNone(title)) {
        yield* Effect.logInfo("thread not titled").pipe(
          Effect.annotateLogs({
            event: "thread.title_skipped",
            threadId: source.id,
            basis,
          })
        );
        return;
      }

      yield* threads
        .send(
          new RecordGeneratedTitle({
            threadId: source.id,
            title: title.value,
            basis,
            replacing: thread.title,
          })
        )
        .pipe(
          Effect.andThen(
            Effect.logInfo("thread titled").pipe(
              Effect.annotateLogs({
                event: "thread.titled",
                threadId: source.id,
                basis,
              })
            )
          ),
          Effect.catchTags({
            ThreadNotFound: skipBecause("thread.title_skipped"),
            ThreadArchivedError: skipBecause("thread.title_skipped"),
          })
        );
    });
  }),
  { retry: policyRetry }
);
