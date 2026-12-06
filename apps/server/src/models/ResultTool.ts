import type { ModelRef } from "@cairn/protocol/Models";
import { JsonObject } from "@cairn/protocol/Policy";
import { RESULT_DOCUMENT } from "@cairn/protocol/Subagents";
import type { ResultDocument } from "@cairn/protocol/Subagents";
import type { DocumentState } from "@cairn/protocol/Thread";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { copyJson } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import type {
  AgentChange,
  ConversationId,
  Cursor,
  DocumentReader,
  EntryId,
  EntryRecord,
  Tx,
} from "@earendil-works/pi-durable";
import {
  defineDoc,
  defineExtension,
  defineTool,
  GenerationTask,
  hook,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable";
import {
  Array as Arr,
  Context,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect";
import { Type } from "typebox";

import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { ChildDoc } from "../brain/SubagentDocs.ts";
import type { ChildState } from "../brain/SubagentDocs.ts";

export const RESULTS_EXTENSION = "cairn.results";

export const RESULT_TOOL_NAME = "submit_result";

export const MAX_RESULT_ATTEMPTS = 2;

export const MAX_SCHEMA_DEPTH = 8;

export const MAX_SCHEMA_BYTES = 16_384;

export const MAX_DIVERGENCE_LENGTH = 4096;

export const NUDGE_TEXT =
  "Your brief asked for a typed result and you have not submitted one. Call submit_result now with your result and its divergence from the brief.";

export const CAP_TEXT =
  "The result was rejected twice; reply in plain text with what you found.";

export const ResultToolText = {
  notTyped:
    "submit_result: this thread was not asked for a typed result. Answer in plain text.",
  accepted: "Result accepted. Your work on this brief is done.",
  already:
    "A result was already accepted; this call changes nothing. Your work on this brief is done.",
  capped: `submit_result: ${CAP_TEXT}`,
  nested:
    "submit_result cannot run inside a code mode script or another tool. End the script and call submit_result yourself, as a direct tool call, with your result and its divergence from the brief.",
  rejected: (attempt: number, errors: string) =>
    `submit_result rejected (attempt ${String(attempt)} of ${String(MAX_RESULT_ATTEMPTS)}):\n${errors}\n${attempt < MAX_RESULT_ATTEMPTS ? "Fix these and call submit_result again." : CAP_TEXT}`,
} as const;

export type ResultState = DocumentState<typeof ResultDocument>;

export const ResultDoc = defineDoc<ResultState>({
  kind: RESULT_DOCUMENT,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ result: null, divergence: "", attempts: 0 }),
  checkpointWhen: () => false,
});

interface AcceptingCallState {
  [key: string]: JsonValue;
  accepted: boolean;
}

const AcceptingCallDoc = defineDoc<AcceptingCallState>({
  kind: "cairn.result-call",
  version: 1,
  scope: "task",
  initial: () => ({ accepted: false }),
  checkpointWhen: () => false,
});

const decodeChildSchema = Schema.decodeUnknownOption(
  Schema.Struct({ resultSchema: Schema.NullOr(JsonObject) })
);

export const SchemaRefusalReason = Schema.Literals([
  "root-union",
  "too-deep",
  "too-large",
  "not-compilable",
]);

export type SchemaRefusalReason = typeof SchemaRefusalReason.Type;

export interface SchemaRefusal {
  readonly reason: SchemaRefusalReason;
  readonly message: string;
}

const COMBINATORS = ["anyOf", "oneOf", "allOf"] as const;

const isJsonArray = (
  value: Schema.Json | undefined
): value is Schema.JsonArray => Arr.isArray(value);

const isJsonObject = (value: Schema.Json | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Arr.isArray(value);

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

const subschemasOf = (schema: JsonObject): ReadonlyArray<JsonObject> => [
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

const depthOf = (schema: JsonObject, cap: number): number =>
  cap <= 1
    ? 1
    : 1 +
      Math.max(
        0,
        ...subschemasOf(schema).map((child) => depthOf(child, cap - 1))
      );

const typesOf = (schema: JsonObject): ReadonlyArray<string> => {
  const declared = schema.type;

  if (Predicate.isString(declared)) {
    return [declared];
  }

  if (isJsonArray(declared)) {
    return declared.filter(Predicate.isString);
  }

  if (Predicate.isObject(schema.properties)) {
    return ["object"];
  }

  if (schema.items !== undefined) {
    return ["array"];
  }

  return [];
};

export const envelopeOf = (schema: JsonObject): JsonObject => ({
  type: "object",
  properties: {
    result: schema,
    divergence: {
      type: "string",
      maxLength: MAX_DIVERGENCE_LENGTH,
      description:
        'How the work differs from the brief, or "None" when it does not.',
    },
  },
  required: ["result", "divergence"],
  additionalProperties: false,
});

const RESULT_TOOL_DESCRIPTION =
  'Submit your final result for the brief and end your work. `result` must match the schema; `divergence` says how the work differs from the brief, or "None". Call it once, when you are done.';

const decodeJsonObject = Schema.decodeUnknownOption(JsonObject);

const toolFor = (schema: JsonObject) => ({
  name: RESULT_TOOL_NAME,
  description: RESULT_TOOL_DESCRIPTION,
  parameters: Type.Unsafe(envelopeOf(schema)),
});

const validateWith = (
  schema: JsonObject,
  args: JsonObject
): Result.Result<JsonObject, string> =>
  Result.try({
    try: (): Option.Option<JsonObject> => {
      const checked: unknown = validateToolArguments(toolFor(schema), {
        type: "toolCall",
        id: "check",
        name: RESULT_TOOL_NAME,
        arguments: args,
      });

      return decodeJsonObject(checked);
    },
    catch: (error) =>
      Predicate.isError(error) ? error.message : "Unknown validation error",
  }).pipe(
    Result.flatMap((checked) =>
      Result.fromOption(checked, () => "  - root: must be an object")
    )
  );

export const checkResultSchema = (
  schema: JsonObject
): Result.Result<JsonObject, SchemaRefusal> => {
  if (
    COMBINATORS.some((keyword) => schema[keyword] !== undefined) ||
    typesOf(schema).length > 1
  ) {
    return Result.fail({
      reason: "root-union",
      message:
        "The result schema's root is a union. Wrap the alternatives in an object property, so the root is one object or type.",
    });
  }

  const bytes = new TextEncoder().encode(JSON.stringify(schema)).length;

  if (bytes > MAX_SCHEMA_BYTES) {
    return Result.fail({
      reason: "too-large",
      message: `The result schema is ${String(bytes)} bytes; the limit is ${String(MAX_SCHEMA_BYTES)}. Shorten its descriptions or split the work.`,
    });
  }

  if (depthOf(schema, MAX_SCHEMA_DEPTH + 1) > MAX_SCHEMA_DEPTH) {
    return Result.fail({
      reason: "too-deep",
      message: `The result schema nests more than ${String(MAX_SCHEMA_DEPTH)} schema levels. Flatten it.`,
    });
  }

  const compiled = validateWith(schema, { result: null, divergence: "None" });

  if (
    Result.isFailure(compiled) &&
    !compiled.failure.startsWith("Validation failed")
  ) {
    return Result.fail({
      reason: "not-compilable",
      message: `The result schema is not valid JSON Schema: ${compiled.failure}`,
    });
  }

  return Result.succeed(schema);
};

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

const parsedContainer = (
  value: Schema.Json,
  types: ReadonlyArray<string>
): Schema.Json => {
  if (!Predicate.isString(value) || types.includes("string")) {
    return value;
  }

  const wantsObject = types.includes("object");
  const wantsArray = types.includes("array");

  if (!wantsObject && !wantsArray) {
    return value;
  }

  return Option.match(decodeJson(value.trim()), {
    onNone: () => value,
    onSome: (parsed) =>
      (wantsArray && isJsonArray(parsed)) ||
      (wantsObject && isJsonObject(parsed))
        ? parsed
        : value,
  });
};

export const repairValue = (
  schema: Schema.Json,
  value: Schema.Json
): Schema.Json => {
  if (!isJsonObject(schema)) {
    return value;
  }

  const members = COMBINATORS.flatMap((keyword) => {
    const listed = schema[keyword];

    return isJsonArray(listed) ? listed.filter(isJsonObject) : [];
  });

  const types = [...typesOf(schema)];

  if (schema.anyOf !== undefined || schema.oneOf !== undefined) {
    types.push(...members.flatMap(typesOf));
  }

  const parsed = parsedContainer(value, types);

  if (isJsonArray(parsed)) {
    const { items } = schema;

    return isJsonObject(items)
      ? parsed.map((item) => repairValue(items, item))
      : parsed;
  }

  if (isJsonObject(parsed)) {
    const properties = isJsonObject(schema.properties) ? schema.properties : {};
    const additional = schema.additionalProperties;

    return Object.fromEntries(
      Object.entries(parsed).map(([key, item]) => {
        const property = properties[key];

        if (property !== undefined) {
          return [key, repairValue(property, item)];
        }

        return [
          key,
          isJsonObject(additional) ? repairValue(additional, item) : item,
        ];
      })
    );
  }

  return parsed;
};

export const repairArguments = (
  schema: JsonObject,
  args: Schema.Json
): Schema.Json => {
  const whole = parsedContainer(args, ["object"]);

  if (!isJsonObject(whole)) {
    return whole;
  }

  const properties = isJsonObject(schema.properties) ? schema.properties : {};
  const { divergence, ...rest } = whole;
  const loose = Object.keys(rest);

  const atTopLevel =
    whole.result === undefined &&
    loose.length > 0 &&
    loose.every((key) => properties[key] !== undefined);

  if (!atTopLevel) {
    return repairValue(envelopeOf(schema), whole);
  }

  const wrapped: JsonObject =
    divergence === undefined ? { result: rest } : { result: rest, divergence };

  return repairValue(envelopeOf(schema), wrapped);
};

export interface AcceptedResult {
  readonly result: Schema.Json;
  readonly divergence: string;
}

export const validateResult = (
  schema: JsonObject,
  args: Schema.Json
): Result.Result<AcceptedResult, string> => {
  const repaired = repairArguments(schema, args);

  if (!isJsonObject(repaired)) {
    return Result.fail(
      "  - root: must be an object with result and divergence"
    );
  }

  return Result.flatMap(validateWith(schema, repaired), (valid) => {
    const { result, divergence } = valid;

    return Predicate.isString(divergence) && result !== undefined
      ? Result.succeed({ result, divergence })
      : Result.fail("  - divergence: must be string");
  }).pipe(
    Result.mapError((message) =>
      (message.split("\n\nReceived arguments:")[0] ?? message)
        .split("\n")
        .filter((line) => line.startsWith("  - "))
        .join("\n")
    )
  );
};

export type ResultMark = "rejected" | "accepted" | "already" | "nudge";

export interface AttemptState {
  readonly used: number;
  readonly accepted: boolean;
  readonly nudged: boolean;
}

export const attemptStateOf = (marks: Iterable<ResultMark>): AttemptState => {
  let used = 0;
  let called = false;
  let nudged = false;

  for (const mark of marks) {
    if (mark === "accepted") {
      return { used: used + 1, accepted: true, nudged };
    }

    if (mark === "rejected") {
      called = true;
      used += 1;
    } else if (mark === "nudge" && !nudged) {
      nudged = true;

      if (!called) {
        used += 1;
      }
    }
  }

  return { used, accepted: false, nudged };
};

export const canSubmit = (state: AttemptState): boolean =>
  !state.accepted && state.used < MAX_RESULT_ATTEMPTS;

export const nudgeDue = (state: AttemptState): boolean =>
  !state.accepted && !state.nudged && state.used < MAX_RESULT_ATTEMPTS;

const textOf = (message: Message): string => {
  if (message.role !== "user") {
    return "";
  }

  return Predicate.isString(message.content)
    ? message.content
    : message.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
};

export const markOf = (entry: EntryRecord): Option.Option<ResultMark> => {
  const message = entry.model?.[0];

  if (message === undefined) {
    return Option.none();
  }

  if (
    ToolResultEntry.is(entry) &&
    message.role === "toolResult" &&
    message.toolName === RESULT_TOOL_NAME
  ) {
    if (message.isError) {
      return Option.some("rejected");
    }

    const said = message.content
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("");

    return Option.some(
      said.trim() === ResultToolText.already ? "already" : "accepted"
    );
  }

  return UserEntry.is(entry) && textOf(message).trim() === NUDGE_TEXT
    ? Option.some("nudge")
    : Option.none();
};

const SCAN_PAGE = 256;

export const readAttemptState = async (
  tx: Tx,
  conversationId: ConversationId,
  through: Option.Option<EntryId> = Option.none()
): Promise<AttemptState> => {
  const marks: Array<ResultMark> = [];

  const scan = async (cursor: Option.Option<Cursor>): Promise<AttemptState> => {
    const page = await tx.scanEntries(
      {
        conversationId,
        order: "ascending",
        ...Option.match(through, {
          onNone: () => ({}),
          onSome: (maxEntryId) => ({ maxEntryId }),
        }),
      },
      SCAN_PAGE,
      Option.getOrUndefined(cursor)
    );

    for (const entry of page.items) {
      if (entry.conversationId === conversationId) {
        marks.push(...Option.toArray(markOf(entry)));
      }
    }

    return page.next === undefined
      ? attemptStateOf(marks)
      : await scan(Option.some(page.next));
  };

  return await scan(Option.none());
};

export const returnedModelOf = (
  messages: ReadonlyArray<Message>
): Option.Option<ModelRef> => {
  const last = messages.findLast((message) => message.role === "assistant");

  return last?.role === "assistant"
    ? Option.some({ provider: last.provider, modelId: last.model })
    : Option.none();
};

const resultSchemaOf = (value: Readonly<ChildState> | undefined) =>
  Option.flatMap(decodeChildSchema(value), (child): Option.Option<JsonObject> =>
    Option.fromNullOr(child.resultSchema)
  );

type Verdict =
  | { readonly kind: "accepted"; readonly value: ResultState }
  | { readonly kind: "already"; readonly value: ResultState }
  | {
      readonly kind: "rejected";
      readonly attempt: number;
      readonly errors: string;
    }
  | { readonly kind: "capped" };

const text = (value: string) => [{ type: "text" as const, text: value }];

export const RESULT_TOOL = defineTool({
  name: RESULT_TOOL_NAME,
  description: RESULT_TOOL_DESCRIPTION,
  parameters: Type.Unsafe<JsonObject>({ type: "object" }),
  constrainedSampling: { type: "json_schema", strict: "prefer" },
  replay: "safe",
  deferred: true,
  callers: ["model", "tools"],
  structuredOutputSchema: Type.Object({
    result: Type.Unknown(),
    divergence: Type.String(),
    attempts: Type.Integer({ minimum: 1 }),
  }),
  prepareArguments: (args) => {
    const parsed = Predicate.isString(args)
      ? decodeJson(args.trim())
      : Option.none();

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return (Option.getOrUndefined(parsed) ?? args) as JsonObject;
  },
  execute: async (args, api, context) => {
    if (api.callId.includes("/")) {
      return {
        output: text(ResultToolText.nested),
        isError: true,
        diagnostics: [{ severity: "error", message: ResultToolText.nested }],
      };
    }

    const child = await api.snapshot(ChildDoc, api.conversationId, context);

    const schema = resultSchemaOf(child);

    if (Option.isNone(schema)) {
      return {
        output: text(ResultToolText.notTyped),
        isError: true,
      };
    }

    const verdict = validateResult(schema.value, args);

    const decided = await api.commit(async (tx): Promise<Verdict> => {
      const state = await readAttemptState(tx, api.conversationId);

      if (state.accepted) {
        const document = await tx.doc(ResultDoc, api.conversationId);

        if (document.attempts > 0) {
          return { kind: "already", value: { ...document } };
        }
      }

      if (!canSubmit(state)) {
        return { kind: "capped" };
      }

      const attempt = state.used + 1;

      if (Result.isFailure(verdict)) {
        return { kind: "rejected", attempt, errors: verdict.failure };
      }

      const document = await tx.doc(ResultDoc, api.conversationId);

      if (document.attempts > 0) {
        const call = await tx.doc(AcceptingCallDoc, api.taskId);

        return {
          kind: call.accepted ? "accepted" : "already",
          value: { ...document },
        };
      }

      document.result = copyJson(verdict.success.result);
      document.divergence = verdict.success.divergence;
      document.attempts = attempt;

      const call = await tx.doc(AcceptingCallDoc, api.taskId);

      call.accepted = true;

      return { kind: "accepted", value: { ...document } };
    }, context);

    if (decided.kind === "accepted") {
      return {
        output: text(ResultToolText.accepted),
        structuredOutput: decided.value,
        control: { terminate: true },
      };
    }

    if (decided.kind === "already") {
      return {
        output: text(ResultToolText.already),
        structuredOutput: decided.value,
        control: { terminate: true },
      };
    }

    if (decided.kind === "capped") {
      return { output: text(ResultToolText.capped), isError: true };
    }

    return {
      output: text(ResultToolText.rejected(decided.attempt, decided.errors)),
      isError: true,
    };
  },
});

export const offerResultTool: AgentChange = {
  modelTools: { add: [RESULT_TOOL] },
};

export const declareSchema = (
  messages: ReadonlyArray<Message>,
  schema: JsonObject
): ReadonlyArray<Message> => {
  const parameters = Type.Unsafe(envelopeOf(schema));

  return messages.map((message) =>
    message.role === "system" &&
    message.toolsAdded?.some((tool) => tool.name === RESULT_TOOL_NAME) === true
      ? {
          ...message,
          toolsAdded: message.toolsAdded.map((tool) =>
            tool.name === RESULT_TOOL_NAME ? { ...tool, parameters } : tool
          ),
        }
      : message
  );
};

export const readResult = async (
  read: DocumentReader,
  conversationId: ConversationId,
  context: ChordContext
): Promise<Option.Option<ResultState>> => {
  const document = await read.snapshot(ResultDoc, conversationId, context);

  return document !== undefined && document.attempts > 0
    ? Option.some({ ...document })
    : Option.none();
};

export class ResultTool extends Context.Service<
  ResultTool,
  {
    readonly extension: CairnExtension;
  }
>()("cairn/server/models/ResultTool") {
  static readonly layer = Layer.succeed(
    ResultTool,
    ResultTool.of({
      extension: {
        order: ExtensionOrder.results,
        extension: defineExtension({
          name: RESULTS_EXTENSION,
          tools: [RESULT_TOOL],
          hooks: [
            hook(GenerationTask, {
              beforeRequest: async (request, api, context) => {
                const child = await api.snapshot(
                  ChildDoc,
                  api.conversationId,
                  context
                );

                return Option.getOrUndefined(
                  Option.map(resultSchemaOf(child), (schema) => ({
                    messages: declareSchema(request.messages, schema),
                  }))
                );
              },
            }),
          ],
        }),
      },
    })
  );
}
