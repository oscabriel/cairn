import { isJsonValue } from "@earendil-works/chord/json";
import type {
  AgentToolResult,
  ToolDefinition,
  ToolExposure,
} from "@earendil-works/pi-coding-agent";
import type {
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { Option, Predicate } from "effect";
import type { Types } from "effect";

export type ToolCallers = ReadonlyArray<"model" | "tools">;

const CALLERS: Readonly<Record<ToolExposure, Option.Option<ToolCallers>>> = {
  direct: Option.some(["model", "tools"]),
  "model-only": Option.some(["model"]),
  codemode: Option.some(["tools"]),
  deferred: Option.some(["tools"]),
  hidden: Option.none(),
};

export const callersOf = (
  exposure: ToolExposure | undefined
): Option.Option<ToolCallers> => CALLERS[exposure ?? "direct"];

export interface PiToolCall {
  readonly name: string;
  readonly args: unknown;
  readonly callId: string;
  readonly cwd: string;
  readonly conversationId: string;
  readonly signal: AbortSignal | undefined;
  readonly onUpdate: (partial: AgentToolResult<unknown>) => void;
}

export type PiToolRunner = (
  call: PiToolCall
) => Promise<AgentToolResult<unknown>>;

const textOf = (result: AgentToolResult<unknown>): string =>
  result.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

export const partialOutput = () => {
  let previous = "";

  return (partial: AgentToolResult<unknown>): Option.Option<string> => {
    const text = textOf(partial);

    const chunk = text.startsWith(previous)
      ? text.slice(previous.length)
      : `\n${text}`;

    previous = text;

    return chunk === "" ? Option.none() : Option.some(chunk);
  };
};

export const resultOf = (
  definition: ToolDefinition,
  result: AgentToolResult<unknown>
): ToolExecutionResult => {
  const adapted: Types.Mutable<ToolExecutionResult> = {
    output: result.content,
  };

  const text = JSON.stringify(result.details);

  if (Predicate.isString(text)) {
    const details: unknown = JSON.parse(text);

    if (isJsonValue(details)) {
      adapted.details = details;
    }
  }

  const structured: unknown = result.structuredContent;

  if (definition.outputSchema !== undefined && isJsonValue(structured)) {
    adapted.structuredOutput = structured;
  }

  if (result.isError === true) {
    adapted.isError = true;
  }

  if (result.usage !== undefined) {
    adapted.usage = result.usage;
  }

  return adapted;
};

export const adaptTool = (
  definition: ToolDefinition,
  replay: "safe" | "unsafe",
  run: PiToolRunner
): Option.Option<ToolRegistration> =>
  Option.map(callersOf(definition.exposure), (callers) => {
    const registration: Types.Mutable<ToolRegistration> = {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      replay,
      callers,
      execute: async (args, api, context) => {
        const agent = await api.agent(context);
        const cwd = agent.cwd ?? "";

        if (cwd === "") {
          throw new Error(
            `${definition.name} has no working directory for this thread; a pi tool always runs in one.`
          );
        }

        const chunks = partialOutput();

        const result = await run({
          name: definition.name,
          args,
          callId: api.callId,
          cwd,
          conversationId: String(api.conversationId),
          signal: context.abortSignal,
          onUpdate: (partial) => {
            const chunk = chunks(partial);

            if (Option.isSome(chunk)) {
              api.output(chunk.value);
            }
          },
        });

        return resultOf(definition, result);
      },
    };

    if (definition.prepareArguments !== undefined) {
      registration.prepareArguments = definition.prepareArguments;
    }

    if (definition.executionMode !== undefined) {
      registration.executionMode = definition.executionMode;
    }

    if (definition.outputSchema !== undefined) {
      registration.structuredOutputSchema = definition.outputSchema;
    }

    return registration;
  });

export const piToolsSection = (
  definitions: ReadonlyArray<ToolDefinition>
): Option.Option<string> => {
  const snippets = definitions.flatMap((definition) =>
    definition.promptSnippet === undefined
      ? []
      : [`- ${definition.name}: ${definition.promptSnippet}`]
  );

  const guidelines = definitions.flatMap((definition) =>
    (definition.promptGuidelines ?? []).map((line) => `- ${line}`)
  );

  if (snippets.length === 0 && guidelines.length === 0) {
    return Option.none();
  }

  const lines = ["Tools from the user's pi extensions:", ...snippets];

  if (guidelines.length > 0) {
    lines.push("", "Guidelines:", ...guidelines);
  }

  return Option.some(lines.join("\n"));
};
