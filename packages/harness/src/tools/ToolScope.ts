import type { ThreadId } from "@cairn/domain/Ids";
import type { PermissionMode, ThreadRole } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  ConversationId,
  ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { Effect, Option } from "effect";

import { readThreadBinding } from "../pi/ThreadDoc.ts";
import { ANTHROPIC_AUTH_ENV } from "../providers/AnthropicGuard.ts";
import { PROVIDER_DESCRIPTORS } from "../providers/ProviderAuthMethod.ts";
import { withTrailerHook } from "./CommitTrailer.ts";

export interface ToolCallScope {
  readonly cwd: string;
  readonly threadId: Option.Option<ThreadId>;
  readonly role: Option.Option<ThreadRole>;
  readonly roleInvalid: boolean;
  readonly mode: PermissionMode;
  readonly conversationId: ConversationId;
  readonly callId: string;
}

const SECRET_ENV_NAMES: ReadonlySet<string> = new Set([
  ...ANTHROPIC_AUTH_ENV,
  ...PROVIDER_DESCRIPTORS.flatMap((descriptor) => descriptor.envVars),
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "OPENCODE_API_KEY",
  "OPENCODE_GO_API_KEY",
]);

const SECRET_ENV_PATTERN =
  /^(?:ANTHROPIC_|CLAUDE_CODE_)|^CAIRN_(?:.*_)?(?:SECRET|TOKEN|KEY)$/u;

export const isSecretEnvName = (name: string): boolean =>
  SECRET_ENV_NAMES.has(name) || SECRET_ENV_PATTERN.test(name);

export const sanitizedEnvironment = (
  source: Readonly<Record<string, string | undefined>>
): Readonly<Record<string, string>> => {
  const env: Record<string, string> = {};

  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && !isSecretEnvName(name)) {
      env[name] = value;
    }
  }

  return env;
};

export const childEnvironment = Effect.sync(() =>
  sanitizedEnvironment(process.env)
);

export const bashEnvironment = Effect.fnUntraced(function* (
  threadId: Option.Option<ThreadId>
) {
  const base = yield* childEnvironment;

  return Option.match(threadId, {
    onNone: () => base,
    onSome: (bound) => withTrailerHook(base, bound),
  });
});

export const toolScopeOf = async (
  api: ToolExecutionApi,
  context: ChordContext
): Promise<Option.Option<ToolCallScope>> => {
  const agent = await api.agent(context);
  const binding = await readThreadBinding(api, api.conversationId, context);

  return Option.map(Option.fromUndefinedOr(agent.cwd), (cwd) => ({
    cwd,
    threadId: binding.threadId,
    role: binding.role,
    roleInvalid: binding.roleInvalid,
    mode: binding.permissions.mode,
    conversationId: api.conversationId,
    callId: api.callId,
  }));
};
