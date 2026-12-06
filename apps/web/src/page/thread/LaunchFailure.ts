import type { ThreadShell } from "@cairn/protocol/Shell";
import { Option, Schema } from "effect";

import { draftHref } from "../../Route.ts";

export const LaunchFailure = Schema.Struct({
  message: Schema.String,
  retryUrl: Schema.Option(Schema.String),
});

export type LaunchFailure = typeof LaunchFailure.Type;

export interface LaunchFailureSource {
  readonly row: Option.Option<ThreadShell>;
  readonly retryDraftId: (threadId: string) => string;
  readonly hasRetryDraft: (draftId: string) => boolean;
}

export const launchFailureOf = ({
  hasRetryDraft,
  retryDraftId,
  row,
}: LaunchFailureSource): Option.Option<LaunchFailure> =>
  Option.flatMap(
    Option.filter(row, (thread) => thread.activity === "failed"),
    (thread) =>
      Option.map(thread.lastError, (message) => {
        const draftId = retryDraftId(thread.id);

        return {
          message,
          retryUrl: Option.some(draftHref(draftId)).pipe(
            Option.filter(() => hasRetryDraft(draftId))
          ),
        };
      })
  );
