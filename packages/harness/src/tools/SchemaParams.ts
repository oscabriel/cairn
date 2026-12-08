import { isJsonValue } from "@earendil-works/chord/json";
import type { JsonValue } from "@earendil-works/chord/json";
import { Result, Schema } from "effect";

export type ToolSchema<A> = Schema.Codec<A, unknown>;

export interface JsonSchemaObject {
  readonly [key: string]: unknown;
  readonly type: "object";
}

export class ToolArgumentsInvalid extends Schema.TaggedError<ToolArgumentsInvalid>()(
  "ToolArgumentsInvalid",
  {
    tool: Schema.String,
    message: Schema.String,
  }
) {}

export const toolParameters = <A>(
  schema: Schema.Codec<A, unknown>
): JsonSchemaObject => {
  const document = Schema.toJsonSchemaDocument(schema);
  const definitions = Object.keys(document.definitions);

  return {
    ...document.schema,
    type: "object",
    ...(definitions.length === 0 ? {} : { $defs: document.definitions }),
  };
};

export const jsonSchemaOf = <A>(
  schema: Schema.Codec<A, unknown>
): { readonly [key: string]: unknown } => {
  const document = Schema.toJsonSchemaDocument(schema);
  const definitions = Object.keys(document.definitions);

  return {
    ...document.schema,
    ...(definitions.length === 0 ? {} : { $defs: document.definitions }),
  };
};

export const toolArgumentsDecoder = <A>(
  tool: string,
  schema: Schema.Codec<A, unknown>
) => {
  const decode = Schema.decodeUnknownResult(schema);

  return (args: unknown): Result.Result<A, ToolArgumentsInvalid> =>
    Result.mapError(
      decode(args),
      (issue) =>
        new ToolArgumentsInvalid({
          tool,
          message: `The ${tool} arguments do not match its parameters: ${issue.message}`,
        })
    );
};

export const toJsonValue = <A>(
  schema: Schema.Codec<A, unknown>
): ((value: A) => JsonValue) => {
  const encode = Schema.encodeSync(Schema.toCodecJson(schema));

  return (value) => {
    const encoded: unknown = encode(value);

    return isJsonValue(encoded) ? encoded : null;
  };
};
