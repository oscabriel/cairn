import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Place } from "./Model.ts";

export const Measurement = Schema.Struct({
  key: Schema.String,
  revision: Schema.String,
  height: Schema.Finite,
});

export type Measurement = typeof Measurement.Type;

export const Message = UiSchema.TaggedEnum({
  Resized: { width: Schema.Finite, height: Schema.Finite },
  Scrolled: {
    scrollTop: Schema.Finite,
    viewportHeight: Schema.Finite,
    place: Place,
    byUser: Schema.Boolean,
    jumpSeq: Schema.Finite,
  },
  SettledScroll: {},
  MeasuredRows: {
    width: Schema.Finite,
    rows: Schema.Array(Measurement),
    offScreen: Schema.Boolean,
  },
  InvalidatedHeights: {},
  Selected: { keys: Schema.Array(Schema.String) },
});

export type Message = typeof Message.Type;
