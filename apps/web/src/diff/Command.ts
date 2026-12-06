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

export const fileElementId = (path: string): string =>
  `diff-file-${encodeURIComponent(path).replaceAll(/[^A-Za-z0-9_-]/gu, "_")}`;

export const fileElementRef = (path: string) =>
  Html.ref(fileElementId(path), "section");

export const DIFF_FETCH_TIMEOUT = Duration.seconds(30);

export class DiffTimedOut extends Schema.TaggedError<DiffTimedOut>()(
  "DiffTimedOut",
  { message: Schema.String }
) {}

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

export const FetchDiffArgs = Schema.Struct({
  version: Schema.Int,
  threadId: ThreadId,
  turn: Schema.Int,
  scope: DiffScope,
  ignoreWhitespace: Schema.Boolean,
});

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

export const diffCommandLayers: Layer.Layer<FetchDiff, never, CairnConnection> =
  FetchDiff.layer;

export const scrollToFile = (path: string) =>
  HtmlCommand.scrollIntoView(
    fileElementRef(path),
    () => DiffPanelMessage.CompletedScrollToFile(),
    { block: "start" }
  );

export type DiffHighlightStage = HighlightStage | "failed";

const markHighlight = (element: HTMLElement, state: string): void => {
  element.dataset.highlight = state;
};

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

export const highlightMessage = (
  language: string,
  stage: DiffHighlightStage
): DiffPanelMessage => HIGHLIGHT_MESSAGES[stage](language);
