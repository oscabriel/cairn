import { Schema } from "effect";

import { DisplayText } from "./Ids.ts";

export const ExecutorStatus = Schema.Struct({
  state: Schema.Literals([
    "connected",
    "needs-sign-in",
    "unreachable",
    "disabled",
  ]),
  detail: Schema.OptionFromNullOr(DisplayText),
  checkedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type ExecutorStatus = typeof ExecutorStatus.Type;

export const ExecutorSignIn = Schema.Struct({
  authorizeUrl: Schema.String.check(Schema.isPattern(/^https?:\/\//u)),
});

export type ExecutorSignIn = typeof ExecutorSignIn.Type;
