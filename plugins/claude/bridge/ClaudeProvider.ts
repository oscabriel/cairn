import type {
  Api,
  AssistantMessageEventStream,
  Message,
  Model,
  Provider,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  createAssistantMessageEventStream,
  createProvider,
  normalizeContext,
} from "@earendil-works/pi-roam/v1/worker";

import type { ClaudeLogin } from "./ClaudeAccount.ts";
import { loginAllowsTurns } from "./ClaudeAccount.ts";
import { PROVIDER_ID } from "./ClaudeModels.ts";

export type ClaudeCall = (
  model: Model<Api>,
  context: TranscriptContext,
  options: SimpleStreamOptions | undefined,
  sink: AssistantMessageEventStream
) => void;

export const AUTH_SOURCE = "claude CLI";

export const claudeProvider = (
  models: ReadonlyArray<Model<Api>>,
  call: ClaudeCall,
  login: () => Promise<ClaudeLogin>
): Provider => {
  const stream = (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions
  ) => {
    const sink = createAssistantMessageEventStream();

    call(model, context, options, sink);

    return sink;
  };

  return createProvider({
    id: PROVIDER_ID,
    name: "Claude",
    auth: {
      apiKey: {
        name: "Claude Code login",
        check: async () =>
          loginAllowsTurns(await login())
            ? { type: "api_key", source: AUTH_SOURCE }
            : undefined,
        resolve: async () =>
          loginAllowsTurns(await login())
            ? { auth: { apiKey: "not-used" }, source: AUTH_SOURCE }
            : undefined,
      },
    },
    models,
    api: { stream, streamSimple: stream },
  });
};

export const providerContext = (
  messages: ReadonlyArray<Message>
): TranscriptContext => normalizeContext({ messages: [...messages] });
