import type { ThinkingLevel } from "@cairn/domain/Types";
import type {
  Api,
  AssistantMessage,
  Context as PiContext,
  Message,
  Model,
  Models,
  StopReason,
  Usage,
} from "@earendil-works/pi-ai";
import { Clock, Effect, Layer, Option, Stream } from "effect";
import { AiError, LanguageModel } from "effect/ai";
import type { Prompt, Response } from "effect/ai";

import type { ResolvedModel } from "../providers/ProviderRegistry.ts";

export interface PiAiTarget {
  readonly models: Models;
  readonly model: Model<Api>;
  readonly level: Option.Option<ThinkingLevel>;
}

export const targetOf = (resolved: ResolvedModel): PiAiTarget => ({
  models: resolved.models,
  model: resolved.model,
  level: resolved.parsed.level,
});

const MODULE = "PiAiLanguageModel";

const FENCED_JSON = /^```(?:json)?\s*(?<body>[\s\S]*?)\s*```$/u;

export const unfenceJson = (text: string): string => {
  const trimmed = text.trim();
  const fenced = FENCED_JSON.exec(trimmed)?.groups?.body;

  if (fenced !== undefined) {
    return fenced;
  }

  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");

  return start !== -1 && end > start ? trimmed.slice(start, end + 1) : trimmed;
};

const textOfUser = (message: Prompt.UserMessage): string =>
  message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

const textOfAssistant = (message: Prompt.AssistantMessage): string =>
  message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const jsonInstruction = (options: LanguageModel.ProviderOptions) => {
  const format = options.responseFormat;

  if (format.type === "text") {
    return Option.none<string>();
  }

  const { jsonSchema } = LanguageModel.defaultCodecTransformer(format.schema);

  return Option.some(
    `Answer with only one JSON object named ${format.objectName}, with no prose and no code fence. It must match this JSON Schema:\n${JSON.stringify(jsonSchema)}`
  );
};

export const contextOf = (
  target: PiAiTarget,
  options: LanguageModel.ProviderOptions,
  timestamp: number
): PiContext => {
  const system: Array<string> = [];
  const messages: Array<Message> = [];

  for (const message of options.prompt.content) {
    if (message.role === "system") {
      system.push(message.content);
    } else if (message.role === "user") {
      messages.push({
        role: "user",
        content: textOfUser(message),
        timestamp,
      });
    } else if (message.role === "assistant") {
      messages.push({
        role: "assistant",
        content: [{ type: "text", text: textOfAssistant(message) }],
        api: target.model.api,
        provider: target.model.provider,
        model: target.model.id,
        usage: ZERO_USAGE,
        stopReason: "stop",
        timestamp,
      });
    }
  }

  const instruction = jsonInstruction(options);
  const prompt = [...system, ...Option.toArray(instruction)].join("\n\n");

  return prompt.length > 0 ? { systemPrompt: prompt, messages } : { messages };
};

const FINISH: { readonly [K in StopReason]: Response.FinishReason } = {
  pending: "unknown",
  stop: "stop",
  length: "length",
  toolUse: "tool-calls",
  error: "error",
  aborted: "error",
  deferred: "pause",
};

const whole = (value: number | undefined): number =>
  Math.max(0, Math.round(value ?? 0));

const usageOf = (usage: Usage): typeof Response.Usage.Encoded => ({
  inputTokens: {
    uncached: whole(usage.input),
    total: whole(usage.input + usage.cacheRead + usage.cacheWrite),
    cacheRead: whole(usage.cacheRead),
    cacheWrite: whole(usage.cacheWrite),
  },
  outputTokens: {
    total: whole(usage.output),
    reasoning: whole(usage.reasoning),
  },
});

const failure = (method: string, description: string) =>
  AiError.make({
    module: MODULE,
    method,
    reason: new AiError.UnknownError({ description }),
  });

const outputText = (
  message: AssistantMessage,
  options: LanguageModel.ProviderOptions
): string => {
  const text = message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");

  return options.responseFormat.type === "json" ? unfenceJson(text) : text;
};

const complete = Effect.fnUntraced(function* (
  target: PiAiTarget,
  options: LanguageModel.ProviderOptions,
  method: string
) {
  const timestamp = yield* Clock.currentTimeMillis;
  const context = contextOf(target, options, timestamp);
  const reasoning = Option.filter(target.level, (level) => level !== "off");

  const message = yield* Effect.tryPromise({
    try: async (signal) =>
      await target.models.completeSimple(target.model, context, {
        signal,
        ...Option.match(reasoning, {
          onNone: () => ({}),
          onSome: (level) => ({ reasoning: level }),
        }),
      }),
    catch: (cause) =>
      failure(
        method,
        `${target.model.provider}/${target.model.id} did not answer: ${cause instanceof Error ? cause.message : "the request failed"}`
      ),
  });

  if (message.stopReason === "error" || message.stopReason === "aborted") {
    return yield* failure(
      method,
      `${target.model.provider}/${target.model.id} ended with ${message.stopReason}: ${message.errorMessage ?? "no detail"}`
    );
  }

  return { message, text: outputText(message, options) };
});

export const makePiAiLanguageModel = (target: PiAiTarget) =>
  LanguageModel.make({
    generateText: (options) =>
      Effect.map(
        complete(target, options, "generateText"),
        ({ message, text }) => [
          { type: "text", text },
          {
            type: "finish",
            reason: FINISH[message.stopReason],
            usage: usageOf(message.usage),
          },
        ]
      ),
    streamText: (options) =>
      Stream.unwrap(
        Effect.map(
          complete(target, options, "streamText"),
          ({ message, text }) =>
            Stream.fromIterable<Response.StreamPartEncoded>([
              { type: "text-start", id: "text-0" },
              { type: "text-delta", id: "text-0", delta: text },
              { type: "text-end", id: "text-0" },
              {
                type: "finish",
                reason: FINISH[message.stopReason],
                usage: usageOf(message.usage),
              },
            ])
        )
      ),
  });

export const PiAiLanguageModel = {
  make: makePiAiLanguageModel,
  layer: (target: PiAiTarget) =>
    Layer.effect(LanguageModel.LanguageModel, makePiAiLanguageModel(target)),
};
