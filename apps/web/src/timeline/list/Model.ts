import { Option, Predicate, Schema } from "effect";
import { UiSchema } from "effect/ui";

export const BrokenControl = Schema.Literals([
  "none",
  "estimate",
  "reflow",
  "anchor",
  "extend",
  "bookmark",
  "wheel",
]);

export type BrokenControl = typeof BrokenControl.Type;

export const Place = UiSchema.TaggedEnum({
  End: {},
  Row: { key: Schema.String, offset: Schema.Finite },
  Anchored: { key: Schema.String, offset: Schema.Finite },
});

export type Place = typeof Place.Type;

export const samePlace = Schema.toEquivalence(Place);

export const Heights = Schema.Record(Schema.String, Schema.Finite);

export type Heights = typeof Heights.Type;

export const Revisions = Schema.Record(Schema.String, Schema.String);

export type Revisions = typeof Revisions.Type;

export const JUMP_OFFSET_PX = 24;

export const Model = Schema.Struct({
  id: Schema.String,
  width: Schema.Finite,
  viewportHeight: Schema.Finite,
  scrollTop: Schema.Finite,
  place: Place,
  heights: Heights,
  revisions: Revisions,
  stale: Heights,
  scrolling: Schema.Boolean,
  extending: Schema.Boolean,
  broken: BrokenControl,
  jumpSeq: Schema.Finite,
  reserve: Schema.Option(Schema.String),
  selected: Schema.Array(Schema.String),
});

export type Model = typeof Model.Type;

export const init = (id: string): Model => ({
  id,
  width: 0,
  viewportHeight: 0,
  scrollTop: 0,
  place: Place.End(),
  heights: {},
  revisions: {},
  stale: {},
  scrolling: false,
  extending: false,
  broken: "none",
  jumpSeq: 0,
  reserve: Option.none(),
  selected: [],
});

export const isMeasuredAt = (
  model: Model,
  key: string,
  revision: string
): boolean => model.revisions[key] === revision;

export const isFollowingEnd = (model: Model): boolean =>
  Predicate.isTagged(model.place, "End") ||
  Predicate.isTagged(model.place, "Anchored");

export const isAnchored = (model: Model): boolean =>
  Predicate.isTagged(model.place, "Anchored");
