// The diff panel's Messages, and the Events it sends its parent. The thread page opens and closes
// the panel (`openDiff`, `toggleDiff`, `closeDiff` in `Model.ts`); the panel tells it when the user
// closed it and when they flipped the whitespace switch, which the page keeps across openings.

import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { DiffScope } from "./Model.ts";

/** Everything the diff panel reacts to. */
export const DiffPanelMessage = UiSchema.TaggedEnum({
  /** Its props name another opening than the one it fetched for. */
  ChangedOpening: {},
  ClickedClose: {},
  ClickedScope: { scope: DiffScope },
  ToggledWhitespace: {},
  ClickedFile: { path: Schema.String },
  ClickedRetry: {},
  SucceededFetchDiff: { version: Schema.Int, patch: Schema.String },
  FailedFetchDiff: { version: Schema.Int, message: Schema.String },
  CompletedScrollToFile: {},
  LoadedLanguage: { language: Schema.String },
  /** A long file's tokens are in the shared cache, a slice more of them: its grammar is loaded. */
  HighlightedCode: { language: Schema.String },
  FailedLanguage: { language: Schema.String },
});

export type DiffPanelMessage = typeof DiffPanelMessage.Type;

/** What the diff panel tells its parent. */
export const DiffPanelEvents = UiSchema.TaggedEnum({
  /** The user closed the panel. */
  Closed: {},
  /** The user flipped the whitespace switch; the parent keeps it for the next opening. */
  ChangedWhitespace: { ignoreWhitespace: Schema.Boolean },
});

export type DiffPanelEvents = typeof DiffPanelEvents.Type;
