import { LinkExecutor, Settings } from "@cairn/domain/aggregates/Settings";
import { ExecutorMcp } from "@cairn/harness/mcp/ExecutorMcp";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import { DateTime, Effect, Option, Redacted, Result, Schema } from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { actorOf } from "./Guard.ts";
import { firstRoute, json, readBody, refuse, route } from "./Http.ts";
import type { Route } from "./Http.ts";

export const ExecutorLinkRequest = Schema.Struct({
  baseUrl: Schema.String.check(Schema.isMaxLength(2048)),
  accessToken: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8192)
  ),
  refreshToken: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(8192))
  ),
  expiresAt: Schema.optionalKey(Schema.Int),
  clientId: Schema.String.check(Schema.isMaxLength(512)),
  connection: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
  ),
});

const isHttpBase = (url: string): boolean =>
  Option.exists(
    Option.liftThrowable(() => new URL(url))(),
    (parsed) => parsed.protocol === "http:" || parsed.protocol === "https:"
  );

export const makeExecutorRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const vault = yield* CredentialVault;
  const executor = yield* ExecutorMcp;
  const access = yield* DomainAccess;

  const link = route("POST", "/api/executor/link", (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, ExecutorLinkRequest);

      if (Option.isNone(body) || !isHttpBase(body.value.baseUrl)) {
        return refuse(
          400,
          "bad_request",
          "Send { baseUrl, accessToken, clientId } with an optional refreshToken, expiresAt (epoch millis) and connection."
        );
      }

      const grant = body.value;

      yield* vault.setExecutorGrant({
        accessToken: Redacted.make(grant.accessToken),
        refreshToken: Option.map(
          Option.fromUndefinedOr(grant.refreshToken),
          (token) => Redacted.make(token)
        ),
        expiresAt: Option.map(
          Option.fromUndefinedOr(grant.expiresAt),
          (millis) => DateTime.makeUnsafe(millis)
        ),
        clientId: grant.clientId,
        baseUrl: grant.baseUrl,
        connection: Option.fromUndefinedOr(grant.connection),
      });

      yield* executor.disconnect;

      const health = yield* executor.healthCheck;

      yield* access.run(
        Effect.gen(function* () {
          const settings = yield* Settings;

          yield* settings.send(
            new LinkExecutor({ url: grant.baseUrl, grant: health.status })
          );
        })
      );

      return json({
        status: health.status,
        toolCount: Option.getOrNull(health.toolCount),
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("linking Executor failed", cause).pipe(
          Effect.as(refuse(500, "executor_link_failed"))
        )
      )
    )
  );

  const status = route("GET", "/api/executor/status", (request) =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const grant = yield* vault.executorGrant;

      if (Option.isNone(grant)) {
        return json({ status: "disabled", toolCount: null });
      }

      const health = yield* executor.healthCheck;

      return json({
        status: health.status,
        toolCount: Option.getOrNull(health.toolCount),
        baseUrl: grant.value.baseUrl,
      });
    })
  );

  return firstRoute([link, status]) satisfies Route;
});
