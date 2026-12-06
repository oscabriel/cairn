import type {
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Api,
  Model,
  Models,
} from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai";
import { Predicate } from "effect";

import { BRIDGE_PROVIDER } from "./HarnessSettings.ts";

export const MAX_WHITESPACE_RUN = 1000;

const WHITESPACE = /\s/u;

export const degenerateArgumentsMessage = (toolName: string): string =>
  `Stream guard stopped the response: the arguments of the ${toolName} tool call reached ${MAX_WHITESPACE_RUN} whitespace characters in a row, so the model's output had degenerated. No tool ran; you can retry your request.`;

const runAfter = (run: number, delta: string): number => {
  let current = run;

  for (const char of delta) {
    current = WHITESPACE.test(char) ? current + 1 : 0;

    if (current >= MAX_WHITESPACE_RUN) {
      return current;
    }
  }

  return current;
};

const degenerated = (
  partial: AssistantMessage,
  index: number
): AssistantMessage => {
  const block = partial.content[index];

  return {
    ...partial,
    content: [...partial.content],
    stopReason: "error",
    errorMessage: degenerateArgumentsMessage(
      block?.type === "toolCall" ? block.name : "unnamed"
    ),
  };
};

const guardEvents = async function* (
  source: AssistantMessageEventStream,
  stop: AbortController
): AsyncGenerator<AssistantMessageEvent> {
  const runs = new Map<number, number>();

  for await (const event of source) {
    if (event.type === "toolcall_delta") {
      const run = runAfter(runs.get(event.contentIndex) ?? 0, event.delta);

      runs.set(event.contentIndex, run);

      if (run >= MAX_WHITESPACE_RUN) {
        stop.abort();

        yield {
          type: "error",
          reason: "error",
          error: degenerated(event.partial, event.contentIndex),
        };

        return;
      }
    }

    yield event;
  }
};

const guardStream = (
  model: Model<Api>,
  open: (signal: AbortSignal) => AssistantMessageEventStream,
  signal: AbortSignal | undefined
): AssistantMessageEventStream => {
  const stop = new AbortController();

  return lazyStream(
    model,
    async () =>
      await Promise.resolve(
        guardEvents(
          open(
            signal === undefined
              ? stop.signal
              : AbortSignal.any([signal, stop.signal])
          ),
          stop
        )
      )
  );
};

export const guardModels = <M extends Models>(models: M): M => {
  const streamSimple: Models["streamSimple"] = (model, context, options) =>
    model.provider === BRIDGE_PROVIDER
      ? models.streamSimple(model, context, options)
      : guardStream(
          model,
          (signal) =>
            models.streamSimple(model, context, { ...options, signal }),
          options?.signal
        );

  return new Proxy(models, {
    get: (target, key) => {
      if (key === "streamSimple") {
        return streamSimple;
      }

      return Predicate.hasProperty(target, key) ? target[key] : undefined;
    },
  });
};
