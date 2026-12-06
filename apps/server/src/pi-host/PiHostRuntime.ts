import { AsyncLocalStorage } from "node:async_hooks";

import type {
  Extension,
  ExtensionContext,
  ExtensionRuntime,
  ExtensionUIContext,
  ExtensionToolContext,
  ToolInfo,
} from "@earendil-works/pi-coding-agent";
import { Effect, Function, Option, Schema } from "effect";
import type { Types } from "effect";

import { errorText } from "../brain/Durable.ts";

export class PiHostUnsupported extends Schema.TaggedError<PiHostUnsupported>()(
  "PiHostUnsupported",
  {
    message: Schema.String,
    api: Schema.String,
  }
) {}

export interface HostEvents {
  notify(message: string, level: string): void;
  dropped(api: string): void;
  appended(customType: string): void;
}

interface LiveCall {
  settled: boolean;
}

const calls = new AsyncLocalStorage<LiveCall>();

export const runInCall = async <A>(execute: () => Promise<A>): Promise<A> => {
  const call: LiveCall = { settled: false };

  try {
    return await calls.run(call, execute);
  } finally {
    call.settled = true;
  }
};

const refuse = (api: string, events: HostEvents): void => {
  const call = calls.getStore();

  if (call !== undefined && !call.settled) {
    throw new PiHostUnsupported({
      message: `The Cairn tools-only pi host does not support ${api}: pi tools run without a pi session, so they cannot post messages, rename sessions or change models. The tool call failed; use the tool's other modes.`,
      api,
    });
  }

  events.dropped(api);
};

const refuseAlways = (api: string) => () => {
  throw new PiHostUnsupported({
    message: `The Cairn tools-only pi host refuses ${api}: it hosts tools only, and providers and MCP servers reach the brain another way.`,
    api,
  });
};

export const refusedRegistrations = (
  runtime: ExtensionRuntime
): ReadonlyArray<string> => {
  const refused: Array<string> = [];

  if (
    runtime.pendingProviderRegistrations.length > 0 ||
    runtime.pendingNativeProviderRegistrations.length > 0
  ) {
    refused.push("registerProvider");
  }

  if (runtime.mcpServers.list().length > 0) {
    refused.push("registerMcpServer");
  }

  if (runtime.pendingVirtualModelRegistrations.length > 0) {
    refused.push("registerVirtualModel");
  }

  return refused;
};

const toolInfos = (extensions: ReadonlyArray<Extension>): Array<ToolInfo> =>
  extensions.flatMap((extension) =>
    [...extension.tools.values()].map(({ definition, sourceInfo }) => {
      const info: Types.Mutable<ToolInfo> = {
        name: definition.name,
        description: definition.description,
        parameters: definition.parameters,
        exposure: definition.exposure ?? "direct",
        sourceInfo,
      };

      if (definition.promptGuidelines !== undefined) {
        info.promptGuidelines = definition.promptGuidelines;
      }

      return info;
    })
  );

export const bindRuntime = (
  runtime: ExtensionRuntime,
  extensions: ReadonlyArray<Extension>,
  events: HostEvents
): void => {
  runtime.getActiveTools = () =>
    extensions.flatMap((extension) => [...extension.tools.keys()]);

  runtime.getAllTools = () => toolInfos(extensions);
  runtime.setActiveTools = Function.constVoid;
  runtime.refreshTools = Function.constVoid;
  runtime.getSettings = () => ({});
  runtime.getCommands = () => [];
  runtime.getSessionName = Function.constUndefined;
  runtime.getThinkingLevel = () => "off";

  runtime.appendEntry = (customType) => {
    events.appended(customType);
  };

  runtime.sendMessage = () => {
    refuse("sendMessage", events);
  };

  runtime.sendUserMessage = () => {
    refuse("sendUserMessage", events);
  };

  runtime.setSessionName = () => {
    refuse("setSessionName", events);
  };

  runtime.setLabel = () => {
    refuse("setLabel", events);
  };

  runtime.setThinkingLevel = () => {
    refuse("setThinkingLevel", events);
  };

  runtime.setModel = async () => {
    refuse("setModel", events);

    return await Promise.resolve(false);
  };

  runtime.registerProvider = refuseAlways("registerProvider");
  runtime.registerNativeProvider = refuseAlways("registerProvider");
  runtime.registerVirtualModel = refuseAlways("registerVirtualModel");
  runtime.mcpServers.register = refuseAlways("registerMcpServer");
};

const plainText = (...args: ReadonlyArray<string>): string => args.at(-1) ?? "";

const inertTheme = new Proxy(
  {},
  { get: (_target, key) => (key === "then" ? undefined : plainText) }
);

const answerNo = async () => await Promise.resolve(false);

const answerNothing = async (): Promise<string | undefined> => {
  await Promise.resolve();

  return Option.getOrUndefined(Option.none<string>());
};

type HostUi = Omit<ExtensionUIContext, "theme"> & { readonly theme: object };

const noUi = (events: HostEvents): HostUi => ({
  select: answerNothing,
  confirm: answerNo,
  input: answerNothing,
  editor: answerNothing,
  custom: async () =>
    await Promise.reject(
      new PiHostUnsupported({
        message:
          "The Cairn tools-only pi host has no UI to show a custom component in.",
        api: "ui.custom",
      })
    ),
  notify: (message, level) => {
    events.notify(message, level ?? "info");
  },
  onTerminalInput: Function.constant(Function.constVoid),
  setStatus: Function.constVoid,
  setWorkingMessage: Function.constVoid,
  setWorkingVisible: Function.constVoid,
  setWorkingIndicator: Function.constVoid,
  setHiddenThinkingLabel: Function.constVoid,
  setWidget: Function.constVoid,
  setFooter: Function.constVoid,
  setHeader: Function.constVoid,
  setTitle: Function.constVoid,
  pasteToEditor: Function.constVoid,
  setEditorText: Function.constVoid,
  getEditorText: () => "",
  addAutocompleteProvider: Function.constVoid,
  setEditorComponent: Function.constVoid,
  getEditorComponent: Function.constUndefined,
  theme: inertTheme,
  getAllThemes: () => [],
  getTheme: Function.constUndefined,
  setTheme: () => ({ success: false, error: "The Cairn pi host has no UI." }),
  getToolsExpanded: Function.constFalse,
  setToolsExpanded: Function.constVoid,
});

type HostSession = ExtensionContext["sessionManager"];

export interface HostContextOptions {
  readonly cwd: string;
  readonly signal: AbortSignal | undefined;
  readonly sessionId: string;
  readonly events: HostEvents;
}

const noSession = (options: HostContextOptions): HostSession => ({
  getCwd: () => options.cwd,
  getSessionDir: () => options.cwd,
  getSessionId: () => options.sessionId,
  getSessionFile: Function.constUndefined,
  getLeafId: Function.constNull,
  getLeafEntry: Function.constUndefined,
  getEntry: Function.constUndefined,
  getLabel: Function.constUndefined,
  getBranch: () => [],
  getHeader: Function.constNull,
  getEntries: () => [],
  getTree: () => [],
  getSessionName: Function.constUndefined,
  buildContextEntries: () => [],
  buildSessionProjection: () => ({
    entries: [],
    messages: [],
    thinkingLevel: "off",
    model: null,
  }),
});

export const hostContext = (
  options: HostContextOptions
): ExtensionToolContext => {
  const context: Omit<
    ExtensionToolContext,
    "ui" | "sessionManager" | "modelRegistry" | "model"
  > & {
    readonly ui: HostUi;
    readonly sessionManager: HostSession;
    readonly modelRegistry?: ExtensionContext["modelRegistry"];
    readonly model?: ExtensionContext["model"];
  } = {
    ui: noUi(options.events),
    mode: "print",
    hasUI: false,
    cwd: options.cwd,
    sessionManager: noSession(options),
    scopedModels: [],
    isIdle: Function.constFalse,
    isProjectTrusted: Function.constFalse,
    signal: options.signal,
    abort: Function.constVoid,
    hasPendingMessages: Function.constFalse,
    shutdown: Function.constVoid,
    getContextUsage: Function.constUndefined,
    compact: Function.constVoid,
    getSystemPrompt: () => "",
    tools: [],
    executeTool: async (name) =>
      await Promise.reject(
        new PiHostUnsupported({
          message: `The Cairn tools-only pi host cannot run ${name} as a nested call: pi tools run without a pi session.`,
          api: "executeTool",
        })
      ),
  };

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return context as ExtensionToolContext;
};

export type HostEvent =
  | { readonly type: "session_start"; readonly reason: "startup" }
  | { readonly type: "session_shutdown"; readonly reason: "quit" };

export const deliver = (
  extensions: ReadonlyArray<Extension>,
  event: HostEvent,
  context: ExtensionToolContext
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.forEach(
    extensions.flatMap((extension) =>
      (extension.handlers.get(event.type) ?? []).map((handler) => ({
        path: extension.path,
        handler,
      }))
    ),
    ({ path, handler }) =>
      Effect.tryPromise({
        try: async () => await handler(event, context),
        catch: (cause) =>
          `${path} failed in ${event.type}: ${errorText(cause)}`,
      }).pipe(
        Effect.match({
          onFailure: (failure): ReadonlyArray<string> => [failure],
          onSuccess: (): ReadonlyArray<string> => [],
        })
      )
  ).pipe(Effect.map((failures) => failures.flat()));
