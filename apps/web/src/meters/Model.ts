import { ThreadId } from "@cairn/protocol/Ids";
import { ServerSettings } from "@cairn/protocol/Settings";
import { Budget, Spend, SpendSummary } from "@cairn/protocol/Spend";
import { UsageSnapshot } from "@cairn/protocol/Usage";
import { Option, Schema } from "effect";

import * as AsyncData from "../AsyncData.ts";

export const MeteredThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  spend: SpendSummary,
});

export type MeteredThread = typeof MeteredThread.Type;

export const MetersContext = Schema.Struct({
  epoch: Schema.Int,
  hasClient: Schema.Boolean,
  usage: Schema.Option(UsageSnapshot),
  threads: Schema.Array(MeteredThread),
});

export type MetersContext = typeof MetersContext.Type;

const remote = <A extends Schema.Top>(schema: A) =>
  AsyncData.schema(schema, Schema.String);

export const BudgetTarget = Schema.Union([
  Schema.TaggedStruct("Default", {}),
  Schema.TaggedStruct("Thread", { threadId: ThreadId, title: Schema.String }),
]);

export type BudgetTarget = typeof BudgetTarget.Type;

export const FormLine = Schema.Literals(["reading", "read", "unread"]);

export type FormLine = typeof FormLine.Type;

export const BudgetForm = Schema.Struct({
  target: BudgetTarget,
  line: FormLine,
  base: Budget,
  dollars: Schema.String,
  tokens: Schema.String,
  saving: Schema.Boolean,
  error: Schema.Option(Schema.String),
});

export type BudgetForm = typeof BudgetForm.Type;

export const Model = Schema.Struct({
  loadedEpoch: Schema.Option(Schema.Int),
  spend: remote(Spend),
  spendAt: Schema.Int,
  server: remote(ServerSettings),
  form: Schema.Option(BudgetForm),
  saved: Schema.Option(Schema.String),
});

export type Model = typeof Model.Type;

export const initial: Model = {
  loadedEpoch: Option.none(),
  spend: AsyncData.Idle(),
  spendAt: 0,
  server: AsyncData.Idle(),
  form: Option.none(),
  saved: Option.none(),
};
