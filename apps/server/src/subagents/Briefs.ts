import { ModelSpec } from "@cairn/protocol/ModelSpecs";
import { Brief } from "@cairn/protocol/Policy";
import type { RuntimeMode } from "@cairn/protocol/Policy";
import type { Budget } from "@cairn/protocol/Spend";
import { Option, Result, Schema } from "effect";

import type { ApprovalPayloadState } from "../brain/CairnDocs.ts";
import { jsonRecordOf, plainCopy } from "../brain/SubagentDocs.ts";
import type { JsonRecord } from "../brain/SubagentDocs.ts";
import { SubagentToolText } from "../brain/SubagentText.ts";
import { checkResultSchema } from "../models/ResultTool.ts";
import { budgetAsked } from "../usage/DefaultBudget.ts";

export interface SpawnArguments {
  readonly description: string;
  readonly brief: string;
  readonly why: Option.Option<string>;
  readonly isolation: Option.Option<string>;
  readonly resultSchema: Option.Option<JsonRecord>;
  readonly wake: Option.Option<string>;
  readonly model: Option.Option<string>;
  readonly doneWhen: Option.Option<ReadonlyArray<string>>;
  readonly maxTokens: Option.Option<number>;
  readonly maxUsd: Option.Option<number>;
}

export const DONE_WHEN_TIMEOUT_SEC = 600;

export const PARENT_ACCEPTS = "The parent accepts the result.";

export const doneWhenOf = (
  argv: Option.Option<ReadonlyArray<string>>
): Result.Result<Brief["doneWhen"], string> => {
  if (Option.isNone(argv)) {
    return Result.succeed([{ text: PARENT_ACCEPTS, judge: { kind: "user" } }]);
  }

  const [first, ...rest] = argv.value;

  if (first === undefined || argv.value.some((part) => part.trim() === "")) {
    return Result.fail(SubagentToolText.doneWhenInvalid);
  }

  return Result.succeed([
    {
      text: `\`${argv.value.join(" ")}\` exits 0`,
      judge: {
        kind: "command",
        argv: [first, ...rest],
        expectExit: 0,
        timeoutSec: DONE_WHEN_TIMEOUT_SEC,
      },
    },
  ]);
};

const encodeBrief = Schema.encodeSync(Brief);

const decodeBrief = Schema.decodeUnknownOption(Brief);

const decodeModelSpec = Schema.decodeOption(ModelSpec);

export const briefOf = (
  args: SpawnArguments,
  mode: RuntimeMode,
  fallback: Budget
): Result.Result<Brief, string> => {
  const schema = Option.map(args.resultSchema, jsonRecordOf);

  const model = Option.map(args.model, (text) => text.trim());

  const spec = Option.flatMap(model, decodeModelSpec);

  if (Option.isSome(model) && Option.isNone(spec)) {
    return Result.fail(SubagentToolText.modelInvalid(model.value));
  }

  if (Option.isSome(schema) && schema.value === null) {
    return Result.fail(SubagentToolText.resultSchemaNotObject);
  }

  const doneWhen = doneWhenOf(args.doneWhen);

  if (Result.isFailure(doneWhen)) {
    return Result.fail(doneWhen.failure);
  }

  for (const named of Option.toArray(
    Option.flatMap(schema, Option.fromNullOr)
  )) {
    const checked = checkResultSchema(named);

    if (Result.isFailure(checked)) {
      return Result.fail(checked.failure.message);
    }
  }

  const budget = budgetAsked(fallback, {
    maxTokens: args.maxTokens,
    maxUsd: args.maxUsd,
  });

  if (Result.isFailure(budget)) {
    return Result.fail(budget.failure);
  }

  return Result.succeed({
    type: "brief",
    title: args.description,
    task: args.brief,
    why: Option.getOrElse(args.why, () => ""),
    avoid: [],
    doneWhen: doneWhen.success,
    workspace: Option.contains(args.isolation, "worktree")
      ? "worktree"
      : "shared",
    base: null,
    writes: [],
    model: Option.getOrNull(spec),
    thinking: null,
    mode,
    mayCommit: false,
    budget: budget.success,
    resultSchema: Option.getOrNull(Option.flatMap(schema, Option.fromNullOr)),
    wake: Option.contains(args.wake, "quiet") ? "quiet" : "answer",
    decisions: [],
  });
};

export const briefPayload = (brief: Brief): ApprovalPayloadState =>
  plainCopy(encodeBrief(brief));

export const briefOfPayload = (
  payload: Readonly<ApprovalPayloadState> | null
): Option.Option<Brief> =>
  payload === null ? Option.none() : decodeBrief(payload);

export const namedSpecOf = (brief: Brief): Option.Option<string> =>
  Option.fromNullOr(brief.model);
