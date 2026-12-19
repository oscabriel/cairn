import type { ThreadId } from "@cairn/domain/Ids";
import {
  DIVERGENCE_MAX_LENGTH,
  TypedResult as TypedResultSchema,
} from "@cairn/domain/Ports";
import type { TypedResult } from "@cairn/domain/Ports";
import {
  MAX_RESULT_ATTEMPTS,
  RESULT_SCHEMA_MAX_BYTES,
  RESULT_SCHEMA_MAX_DEPTH,
  SUBMIT_RESULT_TOOL,
  submitResultOfDetails,
} from "@cairn/domain/SubagentTools";
import { SETTLEMENT_INLINE_LIMIT } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import {
  defineDoc,
  defineDocFamily,
  LiveDoc,
  UserEntry,
} from "@earendil-works/pi-durable";
import type {
  ConversationId,
  Cursor,
  DocumentReader,
  EntryId,
  EntryRecord,
  HookApi,
  Page,
  TaskId,
  Tx,
} from "@earendil-works/pi-durable";
import { Array as Arr, Option, Predicate, Result, Schema } from "effect";

import { toJsonValue } from "./SchemaParams.ts";

export const RESULT_REQUEST_KIND = "cairn.result";

export const MAX_OWED_RUNS = 64;

interface OwedRuns {
  [key: string]: JsonValue;
  from: number;
  before: number;
}

export interface ResultRequestState {
  [key: string]: JsonValue;
  schema: JsonValue;
  calls: number;
  nudgeCounted: boolean;
  accepted: boolean;
  firstRunTask: number | null;
  owedRuns: Array<OwedRuns>;
}

export const ResultRequestDoc = defineDocFamily<ResultRequestState, null>({
  kind: RESULT_REQUEST_KIND,
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({
    schema: null,
    calls: 0,
    nudgeCounted: false,
    accepted: false,
    firstRunTask: null,
    owedRuns: [],
  }),
  checkpointWhen: () => false,
});

export type ResultVerdict =
  | {
      readonly kind: "accepted";
      readonly result: TypedResult;
      readonly attempt: number;
    }
  | { readonly kind: "already" }
  | {
      readonly kind: "rejected";
      readonly attempt: number;
      readonly errors: string;
    }
  | { readonly kind: "capped" }
  | { readonly kind: "not_asked" };

interface ResultCallState {
  [key: string]: JsonValue;
  verdict: JsonValue;
}

const ResultCallDoc = defineDoc<ResultCallState>({
  kind: "cairn.result-call",
  version: 1,
  scope: "task",
  initial: () => ({ verdict: null }),
  checkpointWhen: () => false,
});

export const NUDGE_TEXT =
  "Cairn note: your parent asked for a typed result and you have not submitted one. Call submit_result now with your result and how your work differs from the brief.";

export const RESULT_MISSING_TEXT =
  "It was asked for a typed result and submitted none.";

const LAST_WORDS = "Reply in plain text with what you found, and call report.";

export const ResultToolText = {
  notAsked:
    "submit_result: your parent did not ask this run for a typed result, so nothing was recorded. Call report instead.",
  accepted: "Result accepted. Your work on this brief is done.",
  already:
    "A result was already accepted; this call changes nothing. Your work on this brief is done.",
  capped: `submit_result: no attempts are left of the ${String(MAX_RESULT_ATTEMPTS)} you had, so this call was not checked. ${LAST_WORDS}`,
  nested:
    "submit_result cannot run inside a code mode script or another tool. End the script and call submit_result yourself, as a direct tool call.",
  rejected: (attempt: number, errors: string) =>
    `submit_result rejected (attempt ${String(attempt)} of ${String(MAX_RESULT_ATTEMPTS)}):\n${errors}\n${
      attempt < MAX_RESULT_ATTEMPTS
        ? "Fix these and call submit_result again."
        : `No attempts are left. ${LAST_WORDS}`
    }`,
} as const;

const COMBINATORS = ["anyOf", "oneOf", "allOf"] as const;

const SINGLE_KEYWORDS = [
  "items",
  "additionalItems",
  "additionalProperties",
  "unevaluatedItems",
  "unevaluatedProperties",
  "propertyNames",
  "contains",
  "not",
  "if",
  "then",
  "else",
] as const;

const LIST_KEYWORDS = [...COMBINATORS, "prefixItems"] as const;

const MAP_KEYWORDS = [
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
] as const;

const isJsonArray = (
  value: Schema.Json | undefined
): value is Schema.JsonArray => Arr.isArray(value);

const isJsonObject = (
  value: Schema.Json | undefined
): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Arr.isArray(value);

const subschemasOf = (
  schema: Schema.JsonObject
): ReadonlyArray<Schema.JsonObject> => [
  ...SINGLE_KEYWORDS.flatMap((keyword) => {
    const value = schema[keyword];

    if (isJsonArray(value)) {
      return value.filter(isJsonObject);
    }

    return isJsonObject(value) ? [value] : [];
  }),
  ...LIST_KEYWORDS.flatMap((keyword) => {
    const value = schema[keyword];

    return isJsonArray(value) ? value.filter(isJsonObject) : [];
  }),
  ...MAP_KEYWORDS.flatMap((keyword) => {
    const value = schema[keyword];

    return isJsonObject(value) ? Object.values(value).filter(isJsonObject) : [];
  }),
];

const depthOf = (schema: Schema.JsonObject, cap: number): number =>
  cap <= 1
    ? 1
    : 1 +
      Math.max(
        0,
        ...subschemasOf(schema).map((child) => depthOf(child, cap - 1))
      );

const typesOf = (schema: Schema.JsonObject): ReadonlyArray<string> => {
  const declared = schema.type;

  if (Predicate.isString(declared)) {
    return [declared];
  }

  if (isJsonArray(declared)) {
    return declared.filter(Predicate.isString);
  }

  if (isJsonObject(schema.properties)) {
    return ["object"];
  }

  return schema.items === undefined ? [] : ["array"];
};

const envelopeOf = (schema: Schema.JsonObject): Schema.JsonObject => ({
  type: "object",
  properties: {
    result: schema,
    divergence: {
      type: "string",
      maxLength: DIVERGENCE_MAX_LENGTH,
      description:
        'How the work differs from the brief, or "None" when it does not.',
    },
  },
  required: ["result"],
  additionalProperties: false,
});

export const RESULT_TOOL_DESCRIPTION =
  'Submit the typed result your parent asked for, and end your work on the brief. result must match the schema your parent gave; divergence says how the work differs from the brief, or "None". A rejected call says what did not fit; you have two attempts. Call it only when your parent asked for a typed result.';

const ASKED_DESCRIPTION =
  "Your parent asked this run for a typed result: call this tool once you are done, with result matching its schema. ";

const NO_LINES = "  - root: the result could not be checked";

const failureLines = (failure: unknown): string => {
  const message = Predicate.isError(failure) ? failure.message : "";
  const lines = (message.split("\n\nReceived arguments:")[0] ?? "")
    .split("\n")
    .filter((line) => line.startsWith("  - "));

  return lines.length === 0 ? NO_LINES : lines.join("\n");
};

const validationFailed = (failure: unknown): boolean =>
  Predicate.isError(failure) && failure.message.startsWith("Validation failed");

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

const decodeSchema = Schema.decodeUnknownOption(Schema.JsonObject);

const checkAgainst = (
  schema: Schema.JsonObject,
  args: Schema.JsonObject
): Result.Result<Schema.JsonObject, unknown> =>
  Result.try({
    try: (): Schema.JsonObject => {
      const checked: unknown = validateToolArguments(
        {
          name: SUBMIT_RESULT_TOOL,
          description: RESULT_TOOL_DESCRIPTION,
          parameters: envelopeOf(schema),
        },
        {
          type: "toolCall",
          id: "check",
          name: SUBMIT_RESULT_TOOL,
          arguments: args,
        }
      );

      return Option.getOrElse(
        Option.filter(decodeJson(checked), isJsonObject),
        () => ({})
      );
    },
    catch: (failure) => failure,
  });

export const resultSchemaProblem = (
  schema: Schema.JsonObject
): Option.Option<string> => {
  if (
    COMBINATORS.some((keyword) => schema[keyword] !== undefined) ||
    typesOf(schema).length > 1
  ) {
    return Option.some(
      "The output_schema's root is a union. Wrap the alternatives in an object property, so the root is one object or type."
    );
  }

  const bytes = new TextEncoder().encode(JSON.stringify(schema)).length;

  if (bytes > RESULT_SCHEMA_MAX_BYTES) {
    return Option.some(
      `The output_schema is ${String(bytes)} bytes; the limit is ${String(RESULT_SCHEMA_MAX_BYTES)}. Shorten its descriptions or ask for less.`
    );
  }

  if (depthOf(schema, RESULT_SCHEMA_MAX_DEPTH + 1) > RESULT_SCHEMA_MAX_DEPTH) {
    return Option.some(
      `The output_schema nests more than ${String(RESULT_SCHEMA_MAX_DEPTH)} schema levels. Flatten it.`
    );
  }

  const compiled = checkAgainst(schema, { result: null });

  return Result.isFailure(compiled) && !validationFailed(compiled.failure)
    ? Option.some(
        `The output_schema is not a JSON Schema the brain can check: ${
          Predicate.isError(compiled.failure)
            ? compiled.failure.message
            : "it did not compile"
        }`
      )
    : Option.none();
};

const repairedResult = (
  schema: Schema.JsonObject,
  value: Schema.Json
): Schema.Json => {
  const types = typesOf(schema);

  if (
    !Predicate.isString(value) ||
    types.includes("string") ||
    !(types.includes("object") || types.includes("array"))
  ) {
    return value;
  }

  return Option.getOrElse(
    Option.filter(
      decodeJsonText(value.trim()),
      (parsed) =>
        (types.includes("array") && isJsonArray(parsed)) ||
        (types.includes("object") && isJsonObject(parsed))
    ),
    () => value
  );
};

export interface SubmittedResult {
  readonly result: Schema.Json;
  readonly divergence: string;
}

export const checkResult = (
  schema: Schema.JsonObject,
  submitted: SubmittedResult
): Result.Result<TypedResult, string> => {
  const checked = checkAgainst(schema, {
    result: repairedResult(schema, submitted.result),
    divergence: submitted.divergence,
  });

  if (Result.isFailure(checked)) {
    return Result.fail(failureLines(checked.failure));
  }

  const { result } = checked.success;
  const value = result ?? null;
  const { length } = JSON.stringify(value);

  return length > SETTLEMENT_INLINE_LIMIT
    ? Result.fail(
        `  - result: it is ${String(length)} characters as JSON; the limit is ${String(SETTLEMENT_INLINE_LIMIT)}`
      )
    : Result.succeed({ value, divergence: submitted.divergence });
};

const isNudge = (entry: EntryRecord): boolean =>
  UserEntry.is(entry) &&
  (entry.model ?? []).some(
    (message) =>
      message.role === "user" &&
      (Predicate.isString(message.content)
        ? message.content
        : message.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join("")
      ).trim() === NUDGE_TEXT
  );

const SCAN_PAGE = 128;

type EntryPage = (
  cursor: Option.Option<Cursor>
) => Promise<Page<EntryRecord, Cursor>>;

const holdsNudge = async (
  page: EntryPage,
  cursor: Option.Option<Cursor> = Option.none()
): Promise<boolean> => {
  const found = await page(cursor);

  if (found.items.some(isNudge)) {
    return true;
  }

  return found.next === undefined
    ? false
    : await holdsNudge(page, Option.some(found.next));
};

export const runFirstOf = async (
  reader: Pick<DocumentReader, "snapshot">,
  conversationId: ConversationId,
  context: ChordContext
): Promise<Option.Option<EntryId>> => {
  const live = await reader.snapshot(LiveDoc, conversationId, context);

  return Option.fromUndefinedOr(live?.run?.first);
};

export interface ResultRequest {
  readonly schema: Option.Option<Schema.JsonObject>;
  readonly calls: number;
  readonly nudgeCounted: boolean;
  readonly accepted: boolean;
}

export const NO_RESULT_REQUEST: ResultRequest = {
  schema: Option.none(),
  calls: 0,
  nudgeCounted: false,
  accepted: false,
};

export const freshRequest = (
  schema: Option.Option<Schema.JsonObject>
): ResultRequest => ({ ...NO_RESULT_REQUEST, schema });

const requestOf = (
  state: Readonly<ResultRequestState> | undefined
): ResultRequest =>
  state === undefined
    ? NO_RESULT_REQUEST
    : {
        schema: decodeSchema(state.schema),
        calls: state.calls,
        nudgeCounted: state.nudgeCounted,
        accepted: state.accepted,
      };

const encodeSchema = toJsonValue(Schema.JsonObject);

export const writeResultRequest = async (
  tx: Tx,
  threadId: ThreadId,
  request: ResultRequest
): Promise<ResultRequest> => {
  const state = await tx.doc(ResultRequestDoc, threadId, null);
  const previous = requestOf(state);

  state.schema = Option.match(request.schema, {
    onNone: () => null,
    onSome: encodeSchema,
  });
  state.calls = request.calls;
  state.nudgeCounted = request.nudgeCounted;
  state.accepted = request.accepted;
  state.firstRunTask = null;
  state.owedRuns = [];

  return previous;
};

const owesResult = (request: ResultRequest): boolean =>
  Option.isSome(request.schema) && !request.accepted;

const firstRunOf = (state: Readonly<ResultRequestState> | undefined): number =>
  Predicate.isNumber(state?.firstRunTask) ? state.firstRunTask : 0;

const owedRunsOf = (
  state: Readonly<ResultRequestState> | undefined
): ReadonlyArray<OwedRuns> =>
  Array.isArray(state?.owedRuns) ? state.owedRuns : [];

const withOwedRuns = (
  runs: ReadonlyArray<OwedRuns>,
  next: OwedRuns
): ReadonlyArray<OwedRuns> => {
  const last = runs.at(-1);

  return last?.before === next.from
    ? [...runs.slice(0, -1), { from: last.from, before: next.before }]
    : [...runs, next].slice(-MAX_OWED_RUNS);
};

export const askRunForResult = async (
  tx: Tx,
  threadId: ThreadId,
  runTask: TaskId,
  schema: Option.Option<Schema.JsonObject>
): Promise<void> => {
  const state = await tx.doc(ResultRequestDoc, threadId, null);
  const from = firstRunOf(state);
  const before = Number(runTask);
  const owed = owedRunsOf(state).map((runs) => ({ ...runs }));
  const previous = await writeResultRequest(tx, threadId, freshRequest(schema));

  state.firstRunTask = before;
  state.owedRuns = [
    ...(owesResult(previous) ? withOwedRuns(owed, { from, before }) : owed),
  ];
};

export const readResultRequest = async (
  reader: Pick<DocumentReader, "snapshot">,
  threadId: ThreadId,
  context: ChordContext
): Promise<ResultRequest> =>
  requestOf(await reader.snapshot(ResultRequestDoc, threadId, context));

export const runOwesResult = async (
  reader: Pick<DocumentReader, "snapshot">,
  threadId: ThreadId,
  runTask: TaskId,
  context: ChordContext
): Promise<boolean> => {
  const state = await reader.snapshot(ResultRequestDoc, threadId, context);

  const task = Number(runTask);

  return task < firstRunOf(state)
    ? owedRunsOf(state).some(
        ({ from, before }) => from <= task && task < before
      )
    : owesResult(requestOf(state));
};

const attemptsUsed = (request: ResultRequest): number =>
  request.calls + (request.nudgeCounted ? 1 : 0);

const ResultVerdictSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("accepted"),
    result: TypedResultSchema,
    attempt: Schema.Int,
  }),
  Schema.Struct({ kind: Schema.Literal("already") }),
  Schema.Struct({
    kind: Schema.Literal("rejected"),
    attempt: Schema.Int,
    errors: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("capped") }),
  Schema.Struct({ kind: Schema.Literal("not_asked") }),
]);

const encodeVerdict = toJsonValue(ResultVerdictSchema);

const decodeVerdict = Schema.decodeUnknownOption(ResultVerdictSchema);

export interface ResultCall {
  readonly taskId: TaskId;
  readonly conversationId: ConversationId;
  readonly threadId: ThreadId;
  readonly first: Option.Option<EntryId>;
  readonly submitted: SubmittedResult;
}

const decide = async (tx: Tx, call: ResultCall): Promise<ResultVerdict> => {
  const request = await tx.doc(ResultRequestDoc, call.threadId, null);
  const schema = decodeSchema(request.schema);

  if (Option.isNone(schema)) {
    return { kind: "not_asked" };
  }

  if (request.accepted) {
    return { kind: "already" };
  }

  const { first } = call;

  if (
    request.calls === 0 &&
    !request.nudgeCounted &&
    Option.isSome(first) &&
    (await holdsNudge(
      async (cursor) =>
        await tx.scanEntries(
          {
            conversationId: call.conversationId,
            minEntryId: first.value,
            order: "ascending",
          },
          SCAN_PAGE,
          Option.getOrUndefined(cursor)
        )
    ))
  ) {
    request.nudgeCounted = true;
  }

  const used = attemptsUsed(requestOf(request));

  if (used >= MAX_RESULT_ATTEMPTS) {
    return { kind: "capped" };
  }

  const attempt = used + 1;
  const checked = checkResult(schema.value, call.submitted);

  request.calls += 1;

  if (Result.isFailure(checked)) {
    return { kind: "rejected", attempt, errors: checked.failure };
  }

  request.accepted = true;

  return { kind: "accepted", result: checked.success, attempt };
};

export const decideResult = async (
  tx: Tx,
  call: ResultCall
): Promise<ResultVerdict> => {
  const recorded = await tx.doc(ResultCallDoc, call.taskId);
  const known = decodeVerdict(recorded.verdict);

  if (Option.isSome(known)) {
    return known.value;
  }

  const verdict = await decide(tx, call);

  recorded.verdict = encodeVerdict(verdict);

  return verdict;
};

export const nudgeDue = async (
  api: Pick<HookApi, "snapshot" | "entries" | "conversationId">,
  threadId: ThreadId,
  context: ChordContext
): Promise<boolean> => {
  const request = await readResultRequest(api, threadId, context);

  if (
    Option.isNone(request.schema) ||
    request.accepted ||
    attemptsUsed(request) >= MAX_RESULT_ATTEMPTS
  ) {
    return false;
  }

  const first = await runFirstOf(api, api.conversationId, context);

  if (Option.isNone(first)) {
    return false;
  }

  return !(await holdsNudge(
    async (cursor) =>
      await api.entries(
        { minEntryId: first.value, order: "ascending" },
        SCAN_PAGE,
        Option.getOrUndefined(cursor),
        context
      )
  ));
};

export const declaredMessages = (
  messages: ReadonlyArray<Message>,
  schema: Schema.JsonObject
): ReadonlyArray<Message> =>
  messages.map((message) =>
    message.role === "system" &&
    message.toolsAdded?.some((tool) => tool.name === SUBMIT_RESULT_TOOL) ===
      true
      ? {
          ...message,
          toolsAdded: message.toolsAdded.map((tool) =>
            tool.name === SUBMIT_RESULT_TOOL
              ? {
                  ...tool,
                  description: `${ASKED_DESCRIPTION}${RESULT_TOOL_DESCRIPTION}`,
                  parameters: envelopeOf(schema),
                }
              : tool
          ),
        }
      : message
  );

export const acceptedResultOf = (
  entry: EntryRecord
): Option.Option<TypedResult> =>
  Option.map(
    Option.fromUndefinedOr(
      (entry.model ?? []).find(
        (message) =>
          message.role === "toolResult" &&
          message.toolName === SUBMIT_RESULT_TOOL &&
          !message.isError
      )
    ),
    (message) => (message.role === "toolResult" ? message.details : null)
  ).pipe(
    Option.flatMap(submitResultOfDetails),
    Option.map((details) => ({
      value: details.result,
      divergence: details.divergence,
    }))
  );
