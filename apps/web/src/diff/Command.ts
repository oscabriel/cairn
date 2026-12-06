// The diff panel's effects: asking the brain for a patch (`diff.turn` for one turn, `diff.full`
// for everything up to it), scrolling to a file, and loading a file's grammar when its diff mounts
// (the same lazy shiki chunks the transcript's code blocks use), then tokenizing a long file a
// slice at a time. The fetch is a `Command.Service` whose Layer captures the live connection, so
// the panel requires only `FetchDiff`; every read of the client goes through `withBoundary` (T19).

import { ThreadId } from "@cairn/protocol/Ids";
import { Duration, Effect, Schema, Stream } from "effect";
import type { Layer } from "effect";
import { Command, Mount } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { callFailureText } from "../connection/Failure.ts";
import { highlightStages } from "../timeline/markdown/Highlight.ts";
import type { HighlightStage } from "../timeline/markdown/Highlight.ts";
import { DiffPanelMessage } from "./Message.ts";
import { DiffScope } from "./Model.ts";

/** The element id of a file's diff, from its path. */
export const fileElementId = (path: string): string =>
  `diff-file-${encodeURIComponent(path).replaceAll(/[^A-Za-z0-9_-]/gu, "_")}`;

/** The ref of a file's diff section, for post-commit scrolling. */
export const fileElementRef = (path: string) =>
  Html.ref(fileElementId(path), "section");

/** How long a patch may take before the panel stops waiting and offers Retry (T14). */
export const DIFF_FETCH_TIMEOUT = Duration.seconds(30);

/** A patch that did not arrive within `DIFF_FETCH_TIMEOUT`. */
export class DiffTimedOut extends Schema.TaggedError<DiffTimedOut>()(
  "DiffTimedOut",
  { message: Schema.String }
) {}

/** `fetch`, failing with `DiffTimedOut` once `DIFF_FETCH_TIMEOUT` passes without an answer. */
export const patchInTime = <A, E, R>(fetch: Effect.Effect<A, E, R>) =>
  fetch.pipe(
    Effect.timeoutOrElse({
      duration: DIFF_FETCH_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new DiffTimedOut({
            message: "The diff did not arrive within 30 seconds.",
          })
        ),
    })
  );

/** What fetching a patch sends. */
export const FetchDiffArgs = Schema.Struct({
  version: Schema.Int,
  threadId: ThreadId,
  turn: Schema.Int,
  scope: DiffScope,
  ignoreWhitespace: Schema.Boolean,
});

/**
 * Fetches the patch for one turn, or for the thread's baseline up to it. A newer request switches an
 * older one out: its answer would be dropped anyway (`version`).
 */
export class FetchDiff extends Command.Service<FetchDiff>()(
  "cairn/diff/FetchDiff",
  { args: FetchDiffArgs, success: DiffPanelMessage, mode: "switch" }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ ignoreWhitespace, scope, threadId, turn, version }) =>
        Effect.flatMap(connection.get, (client) =>
          scope === "turn"
            ? client["diff.turn"]({
                threadId,
                fromTurnCount: Math.max(0, turn - 1),
                toTurnCount: turn,
                ignoreWhitespace,
              })
            : client["diff.full"]({
                threadId,
                toTurnCount: turn,
                ignoreWhitespace,
              })
        ).pipe(
          patchInTime,
          withBoundary,
          Effect.match({
            onSuccess: (result) =>
              DiffPanelMessage.SucceededFetchDiff({
                version,
                patch: result.diff,
              }),
            onFailure: (failure) =>
              DiffPanelMessage.FailedFetchDiff({
                version,
                message: callFailureText(failure, {
                  reconnecting: "Cairn is reconnecting. Retry once it is back.",
                  cutOff:
                    "The connection dropped before the diff arrived. Retry when Cairn reconnects.",
                  fallback:
                    "The connection dropped before the diff arrived. Retry when Cairn reconnects.",
                }),
              }),
          })
        );
    })
  );
}

/** The diff panel's Command Layers over the live connection. */
export const diffCommandLayers: Layer.Layer<FetchDiff, never, CairnConnection> =
  FetchDiff.layer;

/**
 * Scrolls the file's diff into view once the render that follows the message commits: the message
 * that loads the patch issues this too, before the file is in the DOM.
 */
export const scrollToFile = (path: string) =>
  HtmlCommand.scrollIntoView(
    fileElementRef(path),
    () => DiffPanelMessage.CompletedScrollToFile(),
    { block: "start" }
  );

/** What a file's highlighting reports: its grammar loaded, a slice tokenized, or the grammar failed. */
export type DiffHighlightStage = HighlightStage | "failed";

const markHighlight = (element: HTMLElement, state: string): void => {
  element.dataset.highlight = state;
};

/**
 * Loads a file's grammar when its diff mounts, then tokenizes `code`, the file's shown lines when
 * they are too long to tokenize while rendering, a slice at a time, reporting each stage. Marks the
 * file `data-highlight` with the result.
 */
export const LoadDiffHighlighting = Mount.makeStream(
  "LoadDiffHighlighting",
  { args: { language: Schema.String, code: Schema.Option(Schema.String) } },
  (element: HTMLElement, { code, language }) =>
    highlightStages(language, code).pipe(
      Stream.map((stage): DiffHighlightStage => stage),
      Stream.onEnd(
        Effect.sync(() => {
          markHighlight(element, "ready");
        })
      ),
      Stream.catchTag("HighlightLoadError", () =>
        Stream.fromEffect(
          Effect.sync((): DiffHighlightStage => {
            markHighlight(element, "failed");

            return "failed";
          })
        )
      )
    )
);

const HIGHLIGHT_MESSAGES: Readonly<
  Record<DiffHighlightStage, (language: string) => DiffPanelMessage>
> = {
  loaded: (language) => DiffPanelMessage.LoadedLanguage({ language }),
  sliced: (language) => DiffPanelMessage.HighlightedCode({ language }),
  failed: (language) => DiffPanelMessage.FailedLanguage({ language }),
};

/** The panel's message for what `language`'s highlighting reported. */
export const highlightMessage = (
  language: string,
  stage: DiffHighlightStage
): DiffPanelMessage => HIGHLIGHT_MESSAGES[stage](language);
