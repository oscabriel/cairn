import { request as httpRequest } from "node:http";
import { createServer } from "node:net";

import { CairnApi } from "@cairn/domain/CairnApi";
import { ModelSpec } from "@cairn/domain/Types";
import { WorkflowNodes } from "@cairn/harness/codemode/Codemode";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { SubagentOperations } from "@cairn/harness/tools/SubagentTools";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxProviderHandle,
  FauxResponseStep,
  Message,
  ToolCall,
} from "@earendil-works/pi-ai";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Redacted,
  Ref,
  Schedule,
  Schema,
  Scope,
} from "effect";

import { BrainServer, brainServer } from "../src/BrainServer.ts";
import type { BrainSettingsPatch } from "../src/config/BrainConfig.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { DoneWhenRegistry } from "../src/ports/DoneWhenRegistry.ts";
import { httpWithBearer } from "../src/ports/PeerLink.ts";
import { SubagentOperationsLive } from "../src/rim/SubagentOperationsLive.ts";
import { testConfigInput, testLimit } from "./TestKit.ts";

export const FAUX_MODEL = ModelSpec.make("faux/faux-1");

export const EVENTUALLY_LIMIT = testLimit(30_000);

export const E2E_LIMIT = testLimit(120_000);

export type CairnClient = Effect.Success<
  ReturnType<typeof CairnApi.clientHttp>
>;

export interface Brain {
  readonly server: BrainServer["Service"];
  readonly access: DomainAccess["Service"];
  readonly pi: PiHarness["Service"];
  readonly nodes: WorkflowNodes["Service"];
  readonly doneWhen: DoneWhenRegistry["Service"];
  readonly faux: Option.Option<FauxProviderHandle>;
  readonly ops: SubagentOperations["Service"];
  readonly stop: Effect.Effect<void>;
}

export interface BrainOptions {
  readonly dataDir: string;
  readonly patch?: Partial<BrainSettingsPatch>;
  readonly faux?: boolean;
  readonly fauxModels?: ReadonlyArray<string>;
  readonly fauxProvider?: string;
  readonly around?: Layer.Layer<never>;
}

const modelsOf = (faux: Option.Option<FauxProviderHandle>) => {
  const models = createModels();

  Option.map(faux, (handle) => {
    models.setProvider(handle.provider);
  });

  return HarnessModels.layerStatic(models);
};

export const operationsOf = (
  context: Context.Context<Layer.Success<ReturnType<typeof brainServer>>>,
  scope: Scope.Scope
) =>
  Layer.buildWithScope(
    SubagentOperationsLive.pipe(Layer.provide(Layer.succeedContext(context))),
    scope
  ).pipe(Effect.map(Context.get(SubagentOperations)));

export const bootBrain = Effect.fnUntraced(function* (options: BrainOptions) {
  const faux =
    options.faux === false
      ? Option.none()
      : Option.some(
          fauxProvider({
            ...(options.fauxProvider === undefined
              ? {}
              : { provider: options.fauxProvider }),
            ...(options.fauxModels === undefined
              ? {}
              : { models: options.fauxModels.map((id) => ({ id })) }),
          })
        );
  const scope = yield* Scope.make();
  const brain = brainServer({
    config: Option.some(testConfigInput(options.dataDir, options.patch)),
    domainStore: "sqlite",
    harnessStore: "sqlite",
    harnessModels: Option.some(modelsOf(faux)),
    bridge: false,
    agentDir: Option.none(),
  }).pipe(Layer.provide(options.around ?? Layer.empty));
  const context = yield* Layer.buildWithScope(brain, scope).pipe(
    Effect.tapCause(() => Scope.close(scope, Exit.void))
  );

  return {
    server: Context.get(context, BrainServer),
    access: Context.get(context, DomainAccess),
    pi: Context.get(context, PiHarness),
    nodes: Context.get(context, WorkflowNodes),
    doneWhen: Context.get(context, DoneWhenRegistry),
    faux,
    ops: yield* operationsOf(context, scope),
    stop: Scope.close(scope, Exit.void),
  } satisfies Brain;
});

export const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

export const toolTurn = (
  calls: ReadonlyArray<readonly [string, ToolCall["arguments"]]>
): AssistantMessage =>
  fauxAssistantMessage(
    calls.map(([name, args], index) =>
      fauxToolCall(name, args, { id: `call_${String(index)}` })
    ),
    { stopReason: "toolUse" }
  );

export const respond = (
  brain: Brain,
  responses: ReadonlyArray<AssistantMessage>
) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses([...responses]);
    });
  });

const ANSWER_STEPS = 200;

export interface Asked {
  readonly offers: (tool: string) => boolean;
  readonly answers: (tool: string) => boolean;
  readonly lastUserText: Option.Option<string>;
}

const askedOf = (messages: ReadonlyArray<Message>): Asked => {
  const offered = new Set(getCurrentTools(messages).map((tool) => tool.name));
  const last = Option.fromUndefinedOr(
    messages.findLast((message) => message.role !== "system")
  );

  return {
    offers: (tool) => offered.has(tool),
    answers: (tool) =>
      Option.exists(
        last,
        (message) => message.role === "toolResult" && message.toolName === tool
      ),
    lastUserText: Option.flatMap(last, (message) =>
      message.role === "user"
        ? Option.some(
            typeof message.content === "string"
              ? message.content
              : message.content
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("\n")
          )
        : Option.none()
    ),
  };
};

export const answerEach = (
  brain: Brain,
  answer: (asked: Asked) => AssistantMessage
) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(
        Array.from(
          { length: ANSWER_STEPS },
          (): FauxResponseStep => (context) => answer(askedOf(context.messages))
        )
      );
    });
  });

export interface Reply {
  readonly status: number;
  readonly body: unknown;
}

export const send = (url: string, init: RequestInit = {}) =>
  Effect.promise(async (): Promise<Reply> => {
    const response = await fetch(url, init);
    const text = await response.text();

    return {
      status: response.status,
      body: text === "" ? null : (JSON.parse(text) as unknown),
    };
  });

export const bearer = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

export const postJson = (
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  send(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

export const Paired = Schema.Struct({
  deviceId: Schema.String,
  token: Schema.String,
  brainId: Schema.String,
  name: Schema.String,
});

export type Paired = typeof Paired.Type;

export const pairDevice = Effect.fnUntraced(function* (
  brain: Brain,
  label: string
) {
  const issued = yield* brain.server.authGate.issuePairingCode();
  const reply = yield* postJson(`${brain.server.baseUrl}/api/auth/pair`, {
    code: issued.code,
    label,
  });

  return yield* Schema.decodeUnknownEffect(Paired)(reply.body);
});

export const withApi = <A, E>(
  brain: Brain,
  token: string,
  use: (api: CairnClient) => Effect.Effect<A, E>
) =>
  CairnApi.clientHttp(brain.server.domainUrl).pipe(
    Effect.flatMap(use),
    Effect.scoped,
    Effect.provide(httpWithBearer(Redacted.make(token)))
  );

export class NotYet extends Schema.TaggedError<NotYet>()("NotYet", {
  what: Schema.String,
  lastSeen: Schema.String,
}) {}

const describeSeen = (seen: Option.Option<unknown>): string =>
  Option.match(seen, {
    onNone: () => "nothing",
    onSome: (value) => JSON.stringify(value)?.slice(0, 4000) ?? "undefined",
  });

export const eventually = <A, E>(
  what: string,
  probe: Effect.Effect<A, E>,
  ready: (value: A) => boolean,
  limit: number = EVENTUALLY_LIMIT
): Effect.Effect<A> =>
  Ref.make(Option.none<unknown>()).pipe(
    Effect.flatMap((last) =>
      probe.pipe(
        Effect.tap((value) => Ref.set(last, Option.some<unknown>(value))),
        Effect.filterOrFail(ready),
        Effect.retry(Schedule.spaced(Duration.millis(50))),
        Effect.timeout(Duration.millis(limit)),
        Effect.catchCause(() =>
          Effect.flatMap(Ref.get(last), (seen) =>
            Effect.die(new NotYet({ what, lastSeen: describeSeen(seen) }))
          )
        )
      )
    )
  );

export const freePort = Effect.callback<number>((resume) => {
  const probe = createServer();

  probe.once("error", (cause) => {
    resume(Effect.die(cause));
  });
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address();
    const port =
      address !== null && typeof address === "object" ? address.port : 0;

    probe.close(() => {
      resume(Effect.succeed(port));
    });
  });
});

export interface SocketClosed {
  readonly code: number;
  readonly reason: string;
}

export interface OpenSocket {
  readonly messages: Queue.Queue<string>;
  readonly closed: Effect.Effect<SocketClosed>;
  readonly close: Effect.Effect<void>;
}

export type SocketOutcome =
  | { readonly _tag: "Open"; readonly socket: OpenSocket }
  | { readonly _tag: "Refused"; readonly code: number };

export const openSocket = (
  url: string,
  headers: Record<string, string> = {}
): Effect.Effect<SocketOutcome, never, Scope.Scope> =>
  Effect.gen(function* () {
    const messages = yield* Queue.unbounded<string>();
    const outcome = yield* Effect.acquireRelease(
      Effect.callback<SocketOutcome>((resume) => {
        const socket = new WebSocket(url, { headers });
        const ended = Deferred.makeUnsafe<SocketClosed>();
        const closed = Deferred.await(ended);

        socket.addEventListener("close", (event) => {
          Deferred.doneUnsafe(
            ended,
            Effect.succeed({ code: event.code, reason: event.reason })
          );
        });

        socket.addEventListener("message", (event) => {
          Queue.offerUnsafe(messages, String(event.data));
        });
        socket.addEventListener("open", () => {
          resume(
            Effect.succeed({
              _tag: "Open",
              socket: {
                messages,
                closed,
                close: Effect.sync(() => {
                  socket.close();
                }),
              },
            })
          );
        });
        socket.addEventListener("error", () => {
          resume(Effect.succeed({ _tag: "Refused", code: 0 }));
        });
      }),
      (opened) => (opened._tag === "Open" ? opened.socket.close : Effect.void)
    );

    return outcome;
  });

export const rawStatus = (
  url: string,
  options: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body?: string;
  }
) =>
  Effect.callback<number>((resume) => {
    const request = httpRequest(url, {
      method: options.method,
      headers: options.headers,
    });

    request.on("response", (response) => {
      response.resume();
      resume(Effect.succeed(response.statusCode ?? 0));
    });
    request.on("error", (cause) => {
      resume(Effect.die(cause));
    });
    request.end(options.body);
  });

export const handshake = (url: string, headers: Record<string, string> = {}) =>
  Effect.callback<number>((resume) => {
    const request = httpRequest(url.replace(/^ws/u, "http"), {
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        ...headers,
      },
    });

    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resume(Effect.succeed(response.statusCode ?? 101));
    });
    request.on("response", (response) => {
      response.resume();
      resume(Effect.succeed(response.statusCode ?? 0));
    });
    request.on("error", (cause) => {
      resume(Effect.die(cause));
    });
    request.end();
  });
