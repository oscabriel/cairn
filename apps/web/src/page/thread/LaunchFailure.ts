// Why a thread's launch failed, read from its shell row, for the thread page's failure line. The
// root passes the row and how it names and finds the draft a failed launch's first message went
// back to, so this module needs neither the root's Model nor the composer's.

import type { ThreadShell } from "@cairn/protocol/Shell";
import { Option, Schema } from "effect";

import { draftHref } from "../../Route.ts";

/** A launch that failed: why, from the shell row, and the draft its first message went back to. */
export const LaunchFailure = Schema.Struct({
  message: Schema.String,
  retryUrl: Schema.Option(Schema.String),
});

export type LaunchFailure = typeof LaunchFailure.Type;

/** What `launchFailureOf` reads: the thread's shell row and the composer's retry drafts. */
export interface LaunchFailureSource {
  /** The routed thread's shell row, when the shell has one. */
  readonly row: Option.Option<ThreadShell>;
  /** The id of the draft a failed launch of `threadId` puts its first message in. */
  readonly retryDraftId: (threadId: string) => string;
  /** Whether the composer holds the draft with that id. */
  readonly hasRetryDraft: (draftId: string) => boolean;
}

/**
 * Why the thread's launch failed, from its shell row, and the draft its first message went back to
 * when this page put it there. None unless the row is `failed` with an error.
 */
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
