import { Schema } from "effect";

import { TrimmedNonEmptyString } from "./Ids.ts";
import { ModelRef, ThinkingLevel } from "./Models.ts";

export const ModelSpec = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z0-9._-]+\/[A-Za-z0-9._:/@~-]+?(?::(?:off|minimal|low|medium|high|xhigh|max))?$/u
  )
).pipe(Schema.brand("ModelSpec"));

export type ModelSpec = typeof ModelSpec.Type;

export const ModelUnready = Schema.Literals([
  "unknown_model",
  "missing_credential",
  "limited",
  "failing",
]);

export type ModelUnready = typeof ModelUnready.Type;

export const ResolvedModel = Schema.Struct({
  spec: ModelSpec,
  model: ModelRef,
  thinkingLevel: Schema.NullOr(ThinkingLevel),
  priced: Schema.Boolean,
});

export type ResolvedModel = typeof ResolvedModel.Type;

export const ModelsCheckInput = Schema.Struct({
  specs: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(64)),
});

export type ModelsCheckInput = typeof ModelsCheckInput.Type;

export const ModelCheckFailure = Schema.Literals([
  "invalid_spec",
  ...ModelUnready.literals,
]);

export type ModelCheckFailure = typeof ModelCheckFailure.Type;

export const ModelCheck = Schema.Struct({
  spec: TrimmedNonEmptyString,
  resolution: Schema.Union([
    Schema.TaggedStruct("Resolved", { resolved: ResolvedModel }),
    Schema.TaggedStruct("Unresolved", { reason: ModelCheckFailure }),
  ]),
});

export type ModelCheck = typeof ModelCheck.Type;
