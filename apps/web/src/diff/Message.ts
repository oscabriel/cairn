import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { DiffScope } from "./Model.ts";

export const DiffPanelMessage = UiSchema.TaggedEnum({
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
  HighlightedCode: { language: Schema.String },
  FailedLanguage: { language: Schema.String },
});

export type DiffPanelMessage = typeof DiffPanelMessage.Type;

export const DiffPanelEvents = UiSchema.TaggedEnum({
  Closed: {},
  ChangedWhitespace: { ignoreWhitespace: Schema.Boolean },
});

export type DiffPanelEvents = typeof DiffPanelEvents.Type;
