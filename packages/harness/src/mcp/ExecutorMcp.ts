import { once } from "node:events";

import type { ExecutorGrantStatus } from "@cairn/domain/Types";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schema,
  Scope,
  SynchronizedRef,
} from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import type { McpClientError, McpSchema } from "effect/ai";
import { Base64 } from "effect/encoding";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import { CredentialVault } from "../vault/CredentialVault.ts";
import type { ExecutorGrantSecret } from "../vault/CredentialVault.ts";

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  {
    status: Schema.OptionFromNullOr(Schema.Int),
    detail: Schema.String,
  }
) {}

export class Unreachable extends Schema.TaggedError<Unreachable>()(
  "Unreachable",
  { detail: Schema.String }
) {}

export class TimedOut extends Schema.TaggedError<TimedOut>()("TimedOut", {
  detail: Schema.String,
}) {}

export class ProtocolError extends Schema.TaggedError<ProtocolError>()(
  "ProtocolError",
  { detail: Schema.String }
) {}

export class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  tool: Schema.String,
  code: Schema.OptionFromNullOr(Schema.Int),
  detail: Schema.String,
}) {}

export const ExecutorOperation = Schema.Literals([
  "connect",
  "listTools",
  "callTool",
  "bootSweep",
]);

export type ExecutorOperation = typeof ExecutorOperation.Type;

export class ExecutorMcpError extends Schema.TaggedError<ExecutorMcpError>()(
  "ExecutorMcpError",
  {
    message: Schema.String,
    operation: ExecutorOperation,
    reason: Schema.Union([
      Unauthorized,
      Unreachable,
      TimedOut,
      ProtocolError,
      ToolError,
    ]),
  }
) {}

export const JsonObject = Schema.Record(Schema.String, Schema.MutableJson);

export type JsonObject = typeof JsonObject.Type;

const decodeJsonObject = Schema.decodeUnknownOption(JsonObject);

export interface ExecutorTool {
  readonly name: string;
  readonly description: Option.Option<string>;
  readonly inputSchema: JsonObject;
}

export interface ExecutorImage {
  readonly data: string;
  readonly mimeType: string;
}

export interface ExecutorToolResult {
  readonly text: string;
  readonly images: ReadonlyArray<ExecutorImage>;
  readonly structured: Option.Option<JsonObject>;
  readonly isError: boolean;
}

export const SweepOutcome = Schema.Literals([
  "declined",
  "not_run",
  "unknown",
  "failed",
]);

export type SweepOutcome = typeof SweepOutcome.Type;

export interface SweepItem {
  readonly requestId: string;
  readonly outcome: SweepOutcome;
}

export interface SweepReport {
  readonly found: number;
  readonly declined: number;
  readonly notRun: number;
  readonly unsettled: ReadonlyArray<SweepItem>;
}

export interface ExecutorHealth {
  readonly status: Exclude<ExecutorGrantStatus, "disabled">;
  readonly toolCount: Option.Option<number>;
}

export interface CallOptions {
  readonly signal?: AbortSignal;
  readonly timeout?: Duration.Duration;
}

export const EXECUTOR_RESUME_TOOL = "resume";

export const ExecutorMcpSettings = Context.Reference<{
  readonly clientName: string;
  readonly clientVersion: string;
  readonly requestTimeout: Duration.Duration;
  readonly healthTimeout: Duration.Duration;
}>("cairn/harness/mcp/ExecutorMcp/ExecutorMcpSettings", {
  defaultValue: () => ({
    clientName: "cairn-brain",
    clientVersion: "1.0.0",
    requestTimeout: Duration.minutes(6),
    healthTimeout: Duration.seconds(5),
  }),
});

export interface ExecutorConnection {
  readonly url: string;
  readonly token: Redacted.Redacted;
}

export const EXECUTOR_MCP_PATH = "/mcp";

export const EXECUTOR_AUTHORIZATION_SERVER_PATH =
  "/.well-known/oauth-authorization-server";

const AuthorizationServer = Schema.Struct({ token_endpoint: Schema.String });

const RenewedTokens = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Finite),
});

const unauthorized = (
  operation: ExecutorOperation,
  detail: string,
  status: Option.Option<number> = Option.none()
) =>
  new ExecutorMcpError({
    message: `Executor ${operation} needs sign-in: ${detail} Sign in to Executor again from Settings.`,
    operation,
    reason: new Unauthorized({ status, detail }),
  });

const unreachable = (operation: ExecutorOperation, detail: string) =>
  new ExecutorMcpError({
    message: `Executor ${operation} failed: ${detail} Retry once it is back.`,
    operation,
    reason: new Unreachable({ detail }),
  });

const connectionWith = (
  mcpPath: string,
  grant: ExecutorGrantSecret
): ExecutorConnection => {
  const url = new URL(mcpPath, grant.baseUrl);

  if (Option.isSome(grant.connection)) {
    url.searchParams.set("connection", grant.connection.value);
  }

  return { url: url.toString(), token: grant.accessToken };
};

const isRefused = (error: ExecutorMcpError): boolean =>
  error.reason._tag === "Unauthorized" &&
  Option.contains(error.reason.status, 401);

export class ExecutorEndpoint extends Context.Service<
  ExecutorEndpoint,
  {
    readonly connection: Effect.Effect<ExecutorConnection, ExecutorMcpError>;
    readonly renewed: Effect.Effect<
      Option.Option<ExecutorConnection>,
      ExecutorMcpError
    >;
  }
>()("cairn/harness/mcp/ExecutorMcp/ExecutorEndpoint") {
  static readonly layerVault = (mcpPath: string = EXECUTOR_MCP_PATH) =>
    Layer.effect(
      ExecutorEndpoint,
      Effect.gen(function* () {
        const vault = yield* CredentialVault;
        const http = yield* HttpClient.HttpClient;

        const renew = Effect.fnUntraced(function* (
          grant: ExecutorGrantSecret,
          refreshToken: Redacted.Redacted
        ) {
          const server = yield* http
            .execute(
              HttpClientRequest.get(
                new URL(
                  EXECUTOR_AUTHORIZATION_SERVER_PATH,
                  grant.baseUrl
                ).toString()
              ).pipe(HttpClientRequest.acceptJson)
            )
            .pipe(
              Effect.flatMap(
                HttpClientResponse.schemaBodyJson(AuthorizationServer)
              ),
              Effect.mapError(() =>
                unreachable(
                  "connect",
                  "Executor did not say where to renew the grant."
                )
              )
            );

          const response = yield* http
            .execute(
              HttpClientRequest.post(server.token_endpoint).pipe(
                HttpClientRequest.acceptJson,
                HttpClientRequest.bodyUrlParams({
                  grant_type: "refresh_token",
                  refresh_token: Redacted.value(refreshToken),
                  client_id: grant.clientId,
                  resource: new URL(mcpPath, grant.baseUrl).toString(),
                })
              )
            )
            .pipe(
              Effect.mapError(() =>
                unreachable(
                  "connect",
                  "Executor did not answer the grant's renewal."
                )
              )
            );

          if (response.status >= 500) {
            return yield* unreachable(
              "connect",
              `Executor answered HTTP ${String(response.status)} to the grant's renewal.`
            );
          }

          if (response.status !== 200) {
            return yield* unauthorized(
              "connect",
              "Executor refused to renew the grant.",
              Option.some(response.status)
            );
          }

          const tokens = yield* HttpClientResponse.schemaBodyJson(
            RenewedTokens
          )(response).pipe(
            Effect.mapError(
              () =>
                new ExecutorMcpError({
                  message:
                    "Executor connect failed: the grant's renewal was not an OAuth token response.",
                  operation: "connect",
                  reason: new ProtocolError({
                    detail: "malformed token response",
                  }),
                })
            )
          );

          const now = yield* DateTime.now;

          const next: ExecutorGrantSecret = {
            ...grant,
            accessToken: Redacted.make(tokens.access_token),
            refreshToken: Option.some(
              tokens.refresh_token === undefined
                ? refreshToken
                : Redacted.make(tokens.refresh_token)
            ),
            expiresAt: Option.map(
              Option.fromUndefinedOr(tokens.expires_in),
              (seconds) => DateTime.add(now, { seconds })
            ),
          };

          yield* vault
            .setExecutorGrant(next)
            .pipe(
              Effect.mapError(() =>
                unreachable(
                  "connect",
                  "the brain could not store the renewed grant."
                )
              )
            );

          return connectionWith(mcpPath, next);
        });

        const held = Effect.flatMap(
          vault.executorGrant,
          Option.match({
            onNone: () =>
              Effect.fail(
                unauthorized("connect", "the brain holds no Executor grant.")
              ),
            onSome: (grant) => Effect.succeed(grant),
          })
        );

        const connection = Effect.gen(function* () {
          const grant = yield* held;
          const now = yield* DateTime.now;

          const expired = Option.exists(grant.expiresAt, (expiresAt) =>
            DateTime.isGreaterThanOrEqualTo(now, expiresAt)
          );

          if (!expired) {
            return connectionWith(mcpPath, grant);
          }

          if (Option.isNone(grant.refreshToken)) {
            return yield* unauthorized(
              "connect",
              "the Executor grant has expired."
            );
          }

          return yield* renew(grant, grant.refreshToken.value);
        });

        const renewed = Effect.flatMap(held, (grant) =>
          Option.match(grant.refreshToken, {
            onNone: () => Effect.succeedNone,
            onSome: (refreshToken) => Effect.asSome(renew(grant, refreshToken)),
          })
        );

        return ExecutorEndpoint.of({ connection, renewed });
      })
    );

  static readonly layerStatic = (connection: ExecutorConnection) =>
    Layer.succeed(
      ExecutorEndpoint,
      ExecutorEndpoint.of({
        connection: Effect.succeed(connection),
        renewed: Effect.succeedNone,
      })
    );
}

const AUTH_STATUSES: ReadonlySet<number> = new Set([401, 403]);

const UNREACHABLE_STATUSES: ReadonlySet<number> = new Set([
  408, 429, 500, 502, 503, 504,
]);

export const translateMcpError =
  (operation: ExecutorOperation, tool: Option.Option<string>) =>
  (error: McpClientError.McpClientError): ExecutorMcpError => {
    const { reason } = error;
    const detail = reason.message;

    const build = (
      described: string,
      cause: Unauthorized | Unreachable | TimedOut | ProtocolError | ToolError
    ) =>
      new ExecutorMcpError({
        message: `Executor ${operation} failed: ${described}`,
        operation,
        reason: cause,
      });

    if (reason._tag === "HttpError") {
      if (AUTH_STATUSES.has(reason.status)) {
        return build(
          `Executor refused the grant (HTTP ${reason.status}). Sign in to Executor again from Settings.`,
          new Unauthorized({ status: Option.some(reason.status), detail })
        );
      }

      return UNREACHABLE_STATUSES.has(reason.status) || reason.status >= 500
        ? build(
            `Executor answered HTTP ${reason.status}. Retry once it is back.`,
            new Unreachable({ detail })
          )
        : build(
            `Executor answered HTTP ${reason.status}, which is not MCP.`,
            new ProtocolError({ detail })
          );
    }

    if (reason._tag === "TimeoutError") {
      return build(
        Option.match(tool, {
          onNone: () =>
            "Executor did not answer in time. Retry once it is back.",
          onSome: (name) =>
            `Executor did not finish the ${name} call in time. Retry it, or pass a longer timeout.`,
        }),
        new TimedOut({ detail })
      );
    }

    if (reason._tag === "TransportError" || reason._tag === "ClosedError") {
      return build(
        "Executor could not be reached. Check that it is running, then retry.",
        new Unreachable({ detail })
      );
    }

    if (
      reason._tag === "ProtocolError" &&
      reason.code !== undefined &&
      Option.isSome(tool)
    ) {
      return build(
        `Executor rejected the ${tool.value} call.`,
        new ToolError({
          tool: tool.value,
          code: Option.some(reason.code),
          detail,
        })
      );
    }

    return build(
      "Executor sent a reply that is not valid MCP.",
      new ProtocolError({ detail })
    );
  };

export const toolResultOf = (
  result: McpSchema.CallToolResult
): ExecutorToolResult => ({
  text: result.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n"),
  images: result.content.flatMap((part) =>
    part.type === "image"
      ? [{ data: Base64.encode(part.data), mimeType: part.mimeType }]
      : []
  ),
  structured: decodeJsonObject(result.structuredContent),
  isError: result.isError === true,
});

const toolOf = (tool: McpSchema.Tool): ExecutorTool => ({
  name: tool.name,
  description: Option.fromUndefinedOr(tool.description),
  inputSchema: Option.getOrElse(decodeJsonObject(tool.inputSchema), () => ({
    type: "object",
  })),
});

const SweepReply = Schema.Struct({
  status: Schema.String,
  reason: Schema.optionalKey(Schema.String),
});

const decodeSweepReply = Schema.decodeUnknownOption(SweepReply);

export const sweepOutcomeOf = (result: ExecutorToolResult): SweepOutcome =>
  Option.match(Option.flatMap(result.structured, decodeSweepReply), {
    onNone: () => "unknown",
    onSome: (reply) => {
      if (reply.status === "completed") {
        return "declined";
      }

      return reply.status === "unavailable" &&
        (reply.reason === "expired" || reply.reason === "not-found")
        ? "not_run"
        : "unknown";
    },
  });

const aborted = (signal: AbortSignal): Effect.Effect<never> =>
  Effect.promise(async (interrupted) => {
    await once(signal, "abort", { signal: interrupted });
  }).pipe(Effect.andThen(Effect.interrupt));

export const abortable = <A, E>(
  effect: Effect.Effect<A, E>,
  signal: Option.Option<AbortSignal>
): Effect.Effect<A, E> =>
  Option.match(signal, {
    onNone: () => effect,
    onSome: (abort) =>
      abort.aborted
        ? Effect.interrupt
        : Effect.raceFirst(effect, aborted(abort)),
  });

interface Session {
  readonly client: McpClient.McpClient;
  readonly scope: Scope.Closeable;
  readonly tools: ReadonlyMap<string, McpSchema.Tool>;
}

export class ExecutorMcp extends Context.Service<
  ExecutorMcp,
  {
    readonly listTools: Effect.Effect<
      ReadonlyArray<ExecutorTool>,
      ExecutorMcpError
    >;
    callTool(
      name: string,
      args: JsonObject,
      options?: CallOptions
    ): Effect.Effect<ExecutorToolResult, ExecutorMcpError>;
    readonly healthCheck: Effect.Effect<ExecutorHealth>;
    bootSweep(
      pendingRequestIds: ReadonlyArray<string>
    ): Effect.Effect<SweepReport>;
    readonly disconnect: Effect.Effect<void>;
  }
>()("cairn/harness/mcp/ExecutorMcp") {
  static readonly layerNoDeps = Layer.effect(
    ExecutorMcp,
    Effect.gen(function* () {
      const endpoint = yield* ExecutorEndpoint;
      const settings = yield* ExecutorMcpSettings;
      const layerScope = yield* Effect.scope;
      const http = yield* HttpClient.HttpClient;
      const current = yield* SynchronizedRef.make(Option.none<Session>());

      const close = (session: Session) => Scope.close(session.scope, Exit.void);

      const open = Effect.fnUntraced(function* (
        connection: ExecutorConnection
      ) {
        const scope = yield* Scope.fork(layerScope);

        const opened = yield* Effect.gen(function* () {
          const transport = yield* McpClient.http({
            url: connection.url,
            protocol: McpProtocol.v2025_06_18,
            headers: {
              authorization: `Bearer ${Redacted.value(connection.token)}`,
            },
          });

          const client = yield* McpClient.make({
            name: settings.clientName,
            version: settings.clientVersion,
            timeout: settings.requestTimeout,
          }).pipe(Effect.provideService(McpClient.Transport, transport));

          const listed = yield* client.listTools();

          return {
            client,
            scope,
            tools: new Map(listed.map((tool) => [tool.name, tool])),
          } satisfies Session;
        }).pipe(
          Effect.provideService(Scope.Scope, scope),
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.mapError(translateMcpError("connect", Option.none())),
          Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause)))
        );

        return opened;
      });

      const connect = Effect.flatMap(endpoint.connection, (connection) =>
        open(connection).pipe(
          Effect.catchIf(isRefused, (refused) =>
            Effect.flatMap(
              endpoint.renewed,
              Option.match({
                onNone: () => Effect.fail(refused),
                onSome: open,
              })
            )
          )
        )
      );

      const session = SynchronizedRef.modifyEffect(current, (existing) =>
        Option.match(existing, {
          onSome: (found) => Effect.succeed([found, existing] as const),
          onNone: () =>
            Effect.map(
              connect,
              (fresh) => [fresh, Option.some(fresh)] as const
            ),
        })
      );

      const disconnect = SynchronizedRef.modifyEffect(current, (existing) =>
        Effect.as(
          Option.match(existing, {
            onNone: () => Effect.void,
            onSome: close,
          }),
          [undefined, Option.none<Session>()] as const
        )
      );

      const dropIfCurrent = (failed: Session) =>
        SynchronizedRef.modifyEffect(current, (existing) =>
          Option.isSome(existing) && existing.value === failed
            ? Effect.as(close(failed), [
                undefined,
                Option.none<Session>(),
              ] as const)
            : Effect.succeed([undefined, existing] as const)
        );

      const dropOnLoss = (failed: Session) => (error: ExecutorMcpError) =>
        error.reason._tag === "Unauthorized" ||
        error.reason._tag === "Unreachable"
          ? dropIfCurrent(failed)
          : Effect.void;

      const listTools = Effect.gen(function* () {
        const found = yield* session;

        return [...found.tools.values()].map(toolOf);
      }).pipe(Effect.withSpan("ExecutorMcp.listTools"));

      const callOnce = Effect.fnUntraced(function* (
        name: string,
        args: JsonObject,
        timeout: Duration.Duration
      ) {
        const found = yield* session;
        const tool = found.tools.get(name);

        if (tool === undefined) {
          return yield* new ExecutorMcpError({
            message: `Executor has no tool named ${name}. List Executor's tools and call one of them.`,
            operation: "callTool",
            reason: new ToolError({
              tool: name,
              code: Option.none(),
              detail: "unknown tool",
            }),
          });
        }

        const result = yield* found.client
          .callTool({ tool, arguments: args }, { timeout })
          .pipe(
            Effect.mapError(translateMcpError("callTool", Option.some(name))),
            Effect.tapError(dropOnLoss(found))
          );

        return toolResultOf(result);
      });

      const callTool = (
        name: string,
        args: JsonObject,
        options: CallOptions = {}
      ): Effect.Effect<ExecutorToolResult, ExecutorMcpError> =>
        abortable(
          callOnce(name, args, options.timeout ?? settings.requestTimeout).pipe(
            Effect.catchIf(isRefused, (refused) =>
              Effect.flatMap(
                endpoint.renewed,
                Option.match({
                  onNone: () => Effect.fail(refused),
                  onSome: () =>
                    callOnce(
                      name,
                      args,
                      options.timeout ?? settings.requestTimeout
                    ),
                })
              )
            )
          ),
          Option.fromUndefinedOr(options.signal)
        ).pipe(
          Effect.withSpan("ExecutorMcp.callTool", {
            attributes: { tool: name },
          })
        );

      const healthCheck = listTools.pipe(
        Effect.timeoutOption(settings.healthTimeout),
        Effect.map((tools): ExecutorHealth =>
          Option.match(tools, {
            onNone: () => ({ status: "unreachable", toolCount: Option.none() }),
            onSome: (found) => ({
              status: "connected",
              toolCount: Option.some(found.length),
            }),
          })
        ),
        Effect.catchTag("ExecutorMcpError", (failure) =>
          Effect.succeed<ExecutorHealth>({
            status:
              failure.reason._tag === "Unauthorized"
                ? "needs-sign-in"
                : "unreachable",
            toolCount: Option.none(),
          })
        ),
        Effect.withSpan("ExecutorMcp.healthCheck")
      );

      const declineOne = (requestId: string) =>
        callTool(EXECUTOR_RESUME_TOOL, {
          requestId,
          response: { action: "decline" },
        }).pipe(
          Effect.map((result): SweepItem => ({
            requestId,
            outcome: sweepOutcomeOf(result),
          })),
          Effect.catchTag("ExecutorMcpError", (failure) =>
            Effect.as(
              Effect.logWarning("Executor boot sweep could not decline").pipe(
                Effect.annotateLogs({
                  event: "executor_sweep_failed",
                  requestId,
                  reason: failure.reason._tag,
                })
              ),
              { requestId, outcome: "failed" } satisfies SweepItem
            )
          )
        );

      const bootSweep = Effect.fn("ExecutorMcp.bootSweep")(function* (
        pendingRequestIds: ReadonlyArray<string>
      ) {
        const unique = [...new Set(pendingRequestIds)];

        if (unique.length === 0) {
          return { found: 0, declined: 0, notRun: 0, unsettled: [] };
        }

        const items = yield* Effect.forEach(unique, declineOne, {
          concurrency: 4,
        });

        const report: SweepReport = {
          found: unique.length,
          declined: items.filter((item) => item.outcome === "declined").length,
          notRun: items.filter((item) => item.outcome === "not_run").length,
          unsettled: items.filter(
            (item) => item.outcome === "unknown" || item.outcome === "failed"
          ),
        };

        yield* Effect.logInfo("Executor boot sweep finished").pipe(
          Effect.annotateLogs({
            event: "executor_sweep",
            found: report.found,
            declined: report.declined,
            notRun: report.notRun,
            unsettled: report.unsettled.length,
          })
        );

        return report;
      });

      yield* Effect.addFinalizer(() => disconnect);

      return ExecutorMcp.of({
        listTools,
        callTool,
        healthCheck,
        bootSweep,
        disconnect,
      });
    })
  );

  static readonly layer = ExecutorMcp.layerNoDeps.pipe(
    Layer.provide(ExecutorEndpoint.layerVault()),
    Layer.provide(FetchHttpClient.layer)
  );
}
