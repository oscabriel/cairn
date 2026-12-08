import { isIP } from "node:net";

import type { Actor } from "@cairn/domain/Auth";
import { Effect, Option, Result } from "effect";
import { Headers } from "effect/http";

import type { AuthGate } from "../auth/AuthGate.ts";
import {
  hostOfHeader,
  hostOfOrigin,
  isLoopbackHost,
} from "../config/Loopback.ts";
import { forbidden, refuse, unauthenticated } from "./Http.ts";
import type { Request, Response } from "./Http.ts";

export type Guarded = Result.Result<Actor, Response>;

export const WILDCARD_HOSTS: ReadonlyArray<string> = ["0.0.0.0", "::", ""];

export interface HostPolicyInput {
  readonly listenHost: string;
  readonly publicUrl: Option.Option<string>;
  readonly allowedOrigins: ReadonlyArray<string>;
  readonly machineNames: ReadonlyArray<string>;
}

export interface HostPolicy {
  readonly loopback: boolean;
  readonly ipLiterals: boolean;
  readonly names: ReadonlySet<string>;
}

const bracketedIpv6 = (host: string): string =>
  isIP(host) === 6 ? `[${host}]` : host;

const normalHost = (host: string): string =>
  bracketedIpv6(host.trim().toLowerCase());

export const isWildcardHost = (host: string): boolean =>
  WILDCARD_HOSTS.includes(host.trim());

export const hostPolicyOf = (input: HostPolicyInput): HostPolicy => {
  const wildcard = isWildcardHost(input.listenHost);
  const configured = [
    ...Option.toArray(Option.flatMap(input.publicUrl, hostOfOrigin)),
    ...input.allowedOrigins.flatMap((origin) =>
      Option.toArray(hostOfOrigin(origin))
    ),
    ...(wildcard ? input.machineNames : [input.listenHost]),
  ];

  return {
    loopback: wildcard || isLoopbackHost(input.listenHost),
    ipLiterals: wildcard,
    names: new Set(configured.map(normalHost)),
  };
};

const isIpLiteral = (host: string): boolean =>
  isIP(host.startsWith("[") ? host.slice(1, -1) : host) !== 0;

export const hostAllowed = (policy: HostPolicy, request: Request): boolean =>
  Option.exists(Headers.get(request.headers, "host"), (header) => {
    const host = normalHost(hostOfHeader(header));

    return (
      host.length > 0 &&
      ((policy.loopback && isLoopbackHost(host)) ||
        (policy.ipLiterals && isIpLiteral(host)) ||
        policy.names.has(host))
    );
  });

export const isSameOrigin = (origin: string, request: Request): boolean =>
  Option.exists(Headers.get(request.headers, "host"), (host) =>
    Option.exists(
      Option.liftThrowable(() => new URL(origin))(),
      (url) =>
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.host === host.trim().toLowerCase()
    )
  );

export const requestOriginAllowed = (
  gate: AuthGate["Service"],
  request: Request
): boolean =>
  Option.match(Headers.get(request.headers, "origin"), {
    onNone: () => true,
    onSome: (origin) =>
      gate.corsAllows(origin) || isSameOrigin(origin, request),
  });

export const hostRefused = (): Response =>
  refuse(
    403,
    "host_refused",
    "This brain does not answer to that host name. Set CAIRN_PUBLIC_URL to the address clients use."
  );

export const originRefused = (): Response =>
  refuse(403, "origin_refused", "This origin may not call this brain.");

export const mediaTypeRefused = (): Response =>
  refuse(415, "unsupported_media_type", "Send the body as application/json.");

export const actorOf = (
  gate: AuthGate["Service"],
  request: Request,
  admit: "device" | "any"
): Effect.Effect<Guarded> =>
  Effect.map(
    gate.authenticate(request),
    Option.match({
      onNone: (): Guarded => Result.fail(unauthenticated()),
      onSome: (actor): Guarded =>
        admit === "device" && actor._tag === "PeerBrain"
          ? Result.fail(forbidden("A peer brain may not do this."))
          : Result.succeed(actor),
    })
  );
