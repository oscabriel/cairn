import type { Tool } from "@earendil-works/pi-ai";
import { Option, Predicate, Schema } from "effect";

export const MCP_SERVER_NAME = "custom-tools";

export const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

export const TOOL_USE_ID_META = "claudecode/toolUseId";

export const ALWAYS_LOAD_META = "anthropic/alwaysLoad";

export interface ToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Schema.JsonObject;
}

export interface ListedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Schema.JsonObject;
  readonly _meta: { readonly [ALWAYS_LOAD_META]: true };
}

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const isJsonArray = (value: Schema.Json): value is Schema.JsonArray =>
  Array.isArray(value);

const asObject = (
  value: Schema.Json | undefined
): Option.Option<Schema.JsonObject> =>
  value !== undefined && isJsonObject(value)
    ? Option.some(value)
    : Option.none();

export const toolDeclaration = (tool: Tool): Option.Option<ToolDeclaration> =>
  decodeJson(tool.parameters).pipe(
    Option.flatMap((schema) => asObject(schema)),
    Option.filter((schema) => schema.type === "object"),
    Option.map((inputSchema) => ({
      name: tool.name,
      description: tool.description,
      inputSchema,
    }))
  );

const ROOT_COMBINATORS = ["anyOf", "oneOf", "allOf"] as const;

type Combinator = (typeof ROOT_COMBINATORS)[number];

const localRefPattern = /^#\/(?<defs>\$defs|definitions)\/(?<name>[^/]+)$/u;

const resolveLocalRef = (
  branch: Schema.Json,
  root: Schema.JsonObject
): Schema.Json => {
  if (!isJsonObject(branch) || !Predicate.isString(branch.$ref)) {
    return branch;
  }

  const match = localRefPattern.exec(branch.$ref);
  const defsKey = match?.groups?.defs;
  const name = match?.groups?.name;

  if (defsKey === undefined || name === undefined) {
    return branch;
  }

  const target = asObject(root[defsKey]).pipe(
    Option.flatMap((defs) => asObject(defs[name]))
  );

  return Option.getOrElse(target, () => branch);
};

const stringsOf = (value: Schema.Json | undefined): ReadonlyArray<string> =>
  value !== undefined && isJsonArray(value)
    ? value.filter(Predicate.isString)
    : [];

const branchGroup = (branch: Schema.Json): Option.Option<string> => {
  if (!isJsonObject(branch)) {
    return Option.none();
  }

  const required = stringsOf(branch.required);

  if (required.length > 0) {
    return Option.some(required.join(", "));
  }

  const keys = Option.match(asObject(branch.properties), {
    onNone: () => [],
    onSome: (properties) => Object.keys(properties),
  });

  return keys.length > 0 ? Option.some(keys.join(", ")) : Option.none();
};

const combinatorNote = (
  combinators: ReadonlyArray<Combinator>,
  branchesOf: (key: Combinator) => ReadonlyArray<Schema.Json>
): string => {
  if (!combinators.includes("anyOf") && !combinators.includes("oneOf")) {
    return "Input constraint: all listed parameters apply together (flattened from a JSON Schema allOf).";
  }

  const key: Combinator = combinators.includes("oneOf") ? "oneOf" : "anyOf";

  const rule =
    key === "oneOf"
      ? "Provide parameters for exactly one of"
      : "Provide parameters for at least one of";

  const groups = [
    ...new Set(
      branchesOf(key).flatMap((branch) => Option.toArray(branchGroup(branch)))
    ),
  ];

  if (groups.length === 0) {
    return `Input constraint: ${rule} the documented parameter groups (flattened from a JSON Schema ${key}).`;
  }

  return `Input constraint: ${rule}: ${groups.map((group) => `(${group})`).join(" or ")}.`;
};

export interface FlattenedSchema {
  readonly schema: Schema.JsonObject;
  readonly note: Option.Option<string>;
}

export const flattenRootCombinators = (
  schema: Schema.JsonObject
): FlattenedSchema => {
  const combinators = ROOT_COMBINATORS.filter((key) => key in schema);

  if (combinators.length === 0) {
    return { schema, note: Option.none() };
  }

  const branchesOf = (key: Combinator): ReadonlyArray<Schema.Json> => {
    const branches = schema[key];

    return branches !== undefined && isJsonArray(branches)
      ? branches.map((branch) => resolveLocalRef(branch, schema))
      : [];
  };

  const properties: Record<string, Schema.Json> = {};
  const required: Array<string> = [];

  const addProperties = (source: Schema.Json) => {
    if (!isJsonObject(source)) {
      return;
    }

    for (const [key, value] of Object.entries(
      Option.getOrElse(asObject(source.properties), () => ({}))
    )) {
      if (!(key in properties)) {
        properties[key] = value;
      }
    }
  };

  const addRequired = (source: Schema.Json) => {
    if (!isJsonObject(source)) {
      return;
    }

    for (const key of stringsOf(source.required)) {
      if (!required.includes(key)) {
        required.push(key);
      }
    }
  };

  addProperties(schema);

  for (const key of combinators) {
    for (const branch of branchesOf(key)) {
      addProperties(branch);
    }
  }

  addRequired(schema);

  for (const branch of branchesOf("allOf")) {
    addRequired(branch);
  }

  const rest = Object.fromEntries(
    Object.entries(schema).filter(
      ([key]) => key !== "required" && !ROOT_COMBINATORS.some((c) => c === key)
    )
  );

  const requiredEntries =
    required.length > 0 ? [["required", required] as const] : [];

  return {
    schema: Object.fromEntries([
      ...Object.entries(rest),
      ["type", "object"] as const,
      ["properties", properties] as const,
      ...requiredEntries,
    ]),
    note: Option.some(combinatorNote(combinators, branchesOf)),
  };
};

export const listTools = (
  tools: ReadonlyArray<ToolDeclaration>
): ReadonlyArray<ListedTool> =>
  tools.map((tool) => {
    const { schema, note } = flattenRootCombinators(tool.inputSchema);

    return {
      name: tool.name,
      description: Option.match(note, {
        onNone: () => tool.description,
        onSome: (text) =>
          tool.description.length > 0 ? `${text}\n\n${tool.description}` : text,
      }),
      inputSchema: schema,
      _meta: { [ALWAYS_LOAD_META]: true },
    };
  });

export const piToolName = (
  servedName: string,
  tools: ReadonlyArray<ToolDeclaration>
): Option.Option<string> => {
  if (!servedName.startsWith(MCP_TOOL_PREFIX)) {
    return Option.none();
  }

  const bare = servedName.slice(MCP_TOOL_PREFIX.length);

  return Option.fromNullishOr(tools.find((tool) => tool.name === bare)?.name);
};
