import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { ConnectionState } from "../connection/Reconnect.ts";
import type { Connection } from "../connection/Reconnect.ts";
import { TYPE } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { statusGlyph } from "../ui/Glyph.ts";
import { TONE_TEXT } from "../ui/Tone.ts";

export const LIVE_WORD = "Connected";

export const connectionWord = (state: ConnectionState): Option.Option<string> =>
  ConnectionState.match(state, {
    Connecting: ({ attempt }) =>
      Option.some(attempt === 0 ? "Connecting" : "Reconnecting"),
    Syncing: () => Option.some("Catching up"),
    Live: () => Option.none(),
    Backoff: () => Option.some("Reconnecting"),
  });

export const connectionMark = <Msg>(h: Html.H<Msg>, connection: Connection) => {
  const word = connectionWord(connection.state);

  return h.span
    .attr("data-testid", "connection-state")
    .attr("data-state", connection.state._tag)
    .attr("role", "status")
    .class(
      Option.match(word, {
        onNone: () => "sr-only",
        onSome: () =>
          classNames(
            "inline-flex shrink-0 items-center gap-(--space-1-5) whitespace-nowrap text-ink-2",
            TYPE.small
          ),
      })
    )
    .children(
      Option.match(word, {
        onNone: () => [LIVE_WORD],
        onSome: (text) => [
          h.span
            .class(classNames("inline-flex", TONE_TEXT.waiting))
            .children(statusGlyph(h, "busy", "regular")),
          h.span.children(text),
        ],
      })
    );
};
