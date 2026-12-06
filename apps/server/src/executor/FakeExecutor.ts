import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import {
  Clock,
  Effect,
  Layer,
  Option,
  Predicate,
  Random,
  Schema,
} from "effect";
import type { Scope } from "effect";

import { ExecutorGrant } from "./ExecutorGrant.ts";
import { ExecutorLink } from "./ExecutorLink.ts";

type Json = Schema.MutableJson;

type JsonRecord = Schema.MutableJsonObject;

interface Pending {
  readonly requestId: string;
  readonly path: string;
  readonly input: JsonRecord;
  readonly expiresAt: number;
}

export interface FakeGrant {
  serverUrl: string;
  clientInformation: { client_id: string };
  tokens: {
    access_token: string;
    token_type: string;
    refresh_token: string;
    expires_in: number;
  };
}

export interface FakeExecutorHandle {
  readonly origin: string;
  readonly serverUrl: string;
  readonly state: {
    ttlMs: number;
    executorApp: boolean;
    refreshes: number;
    invalidGrants: number;
    failTokenOnce: number | undefined;
    hangInitialize: boolean;
    failCallOnce: number | undefined;
    hangDiscovery: boolean;
    hangToken: boolean;
    programPauses: number;
    holdRegisters: number;
    registersHeld: number;
    sessionsOpened: number;
    extraContent: Array<JsonRecord>;
    readonly log: Array<{ tool: string; args: JsonRecord }>;
  };
  readonly marks: Array<string>;
  readonly pending: Map<string, Pending>;
  issueGrant(): FakeGrant;
  consent(authorizationUrl: string): { code: string; state: string };
  restart(): void;
  stop(): void;
  expireAccess(): void;
  revoke(): void;
  endSessions(): void;
  release(): void;
  releaseRegister(): void;
  dropStalled(): void;
  calls(tool: string): ReadonlyArray<{ tool: string; args: JsonRecord }>;
}

const decodeRecord = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.MutableJson)
);

const decodeBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.MutableJson))
);

const recordOf = (value: Json | undefined): JsonRecord =>
  Option.getOrElse(decodeRecord(value), () => ({}));

const stringOf = (value: Json | undefined) =>
  Predicate.isString(value) ? value : "";

const readBody = async (request: IncomingMessage) => await text(request);

const json = (
  response: ServerResponse,
  status: number,
  body: Json,
  headers: Record<string, string> = {}
) => {
  response.writeHead(status, {
    "content-type": "application/json",
    ...headers,
  });
  response.end(JSON.stringify(body));
};

const CONNECTION = "con_cairn";

const appOf = (path: string) =>
  path.replace(/^tools\./u, "").split(".")[0] ?? "";

const completed = (value: Array<Json>) => ({
  status: "completed",
  execution: { value, toolCalls: [] },
  unavailableApps: [],
});

const noTool = (path: string) => ({
  path,
  ok: false,
  error: { kind: "tool", message: `No tool at ${path}` },
});

const repoPath = (input: JsonRecord) => {
  const path = recordOf(input.path);
  const { owner, repo } = path;

  return Predicate.isString(owner) && Predicate.isString(repo)
    ? `${owner}/${repo}`
    : "?";
};

const build = (now: () => number, mintToken: () => string) => {
  let origin = "";
  const sessions = new Set<string>();
  const pending = new Map<string, Pending>();
  const ended = new Map<string, "answered" | "expired">();
  const marks: Array<string> = [];

  const codes = new Map<
    string,
    { challenge: string; redirect: string; clientId: string }
  >();

  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();
  const tokenSessions = new Map<string, number>();
  const endedSessions = new Set<number>();
  let approvals = 0;
  const hanging: Array<() => void> = [];
  const heldRegisters: Array<() => void> = [];
  const stalled: Array<() => void> = [];
  let registrations = 0;
  let next = 0;

  const state: FakeExecutorHandle["state"] = {
    ttlMs: 60_000,
    executorApp: false,
    refreshes: 0,
    invalidGrants: 0,
    hangInitialize: false,
    failCallOnce: undefined,
    hangDiscovery: false,
    hangToken: false,
    programPauses: 1,
    holdRegisters: 0,
    registersHeld: 0,
    failTokenOnce: undefined,
    sessionsOpened: 0,
    extraContent: [],
    log: [],
  };

  const issueTokens = (inherited?: number) => {
    if (inherited === undefined) {
      approvals += 1;
    }

    const session = inherited ?? approvals;
    const access = `at_${mintToken()}`;
    const refresh = `rt_${mintToken()}`;

    accessTokens.add(access);
    refreshTokens.add(refresh);
    tokenSessions.set(access, session);
    tokenSessions.set(refresh, session);

    return {
      access_token: access,
      refresh_token: refresh,
      token_type: "Bearer",
      expires_in: 3600,
    };
  };

  const ask = (path: string, input: JsonRecord) => {
    next += 1;

    const request: Pending = {
      requestId: `apr_${next}`,
      path,
      input,
      expiresAt: now() + state.ttlMs,
    };

    pending.set(request.requestId, request);

    const [app = "", ...tool] = path.replace(/^tools\./u, "").split(".");

    return {
      status: "approval-required",
      requestId: request.requestId,
      invocation: {
        app,
        tool: tool.join("."),
        version: "v1",
        kind: "mutation",
        input,
      },
      elicitation: {
        mode: "form",
        message: `Approve ${path}?\n${JSON.stringify(input)}`,
      },
      expiresAt: request.expiresAt,
    };
  };

  const run = (path: string, input: JsonRecord) => {
    if (path === "tools.spike.mark") {
      const id = stringOf(input.id);

      marks.push(id);

      return { path, ok: true, value: { marked: id, count: marks.length } };
    }

    if (path === "tools.github.issues.create") {
      return {
        path,
        ok: true,
        value: { number: 1, title: input.body ?? null },
      };
    }

    return noTool(path);
  };

  const hang = async () => {
    const { promise, resolve } = Promise.withResolvers<null>();

    hanging.push(() => {
      resolve(null);
    });
    await promise;

    return completed([
      { path: "tools.spike.hang", ok: true, value: "released" },
    ]);
  };

  const call = (args: JsonRecord) => {
    const calls = Array.isArray(args.calls) ? args.calls : [args.calls];
    const first = recordOf(calls[0]);
    const path = stringOf(first.path);
    const input = recordOf(first.input);

    switch (path) {
      case "tools.spike.mark":
      case "tools.github.issues.create": {
        return ask(path, input);
      }

      case "tools.spike.marks": {
        return completed([{ path, ok: true, value: [...marks] }]);
      }

      case "tools.spike.form": {
        next += 1;

        const requestId = `elc_${next}`;

        pending.set(requestId, {
          requestId,
          path,
          input,
          expiresAt: now() + state.ttlMs,
        });

        return {
          status: "input-required",
          requestId,
          tool: { app: "spike", tool: "form" },
          elicitation: { mode: "form", message: "Name?" },
          expiresAt: now() + state.ttlMs,
        };
      }

      case "tools.github.repos.get": {
        return completed([
          { path, ok: true, value: { full_name: repoPath(input) } },
        ]);
      }

      case "tools.executor.apps.list": {
        return completed([
          state.executorApp
            ? { path, ok: true, value: ["github", "spike"] }
            : noTool(path),
        ]);
      }

      default: {
        return completed([noTool(path)]);
      }
    }
  };

  const search = (args: JsonRecord) => {
    const own = state.executorApp
      ? [
          {
            path: "tools.executor.apps.list",
            description: "List apps",
            input: "{}",
          },
        ]
      : [];

    const apps = [
      {
        path: "tools.spike.mark",
        description: "Mark",
        input: "{ id: string }",
      },
      {
        path: "tools.github.repos.get",
        description: "Get a repository",
        input: "{ path: { owner: string; repo: string } }",
      },
    ];

    const { namespace } = args;

    const items = [...apps, ...own].filter(
      (entry) =>
        !Predicate.isString(namespace) ||
        namespace === "" ||
        appOf(entry.path) === namespace
    );

    return {
      items,
      namespaces: [],
      remaining: 0,
      next: null,
      unavailableApps: [],
    };
  };

  const resume = (args: JsonRecord) => {
    const requestId = stringOf(args.requestId);
    const action = stringOf(recordOf(args.response).action);
    const request = pending.get(requestId);

    if (request === undefined) {
      return {
        status: "unavailable",
        requestId,
        reason: ended.get(requestId) ?? "not-found",
        message: "No such request.",
      };
    }

    pending.delete(requestId);

    if (request.expiresAt <= now()) {
      ended.set(requestId, "expired");

      return {
        status: "unavailable",
        requestId,
        reason: "expired",
        message: "Expired.",
      };
    }

    ended.set(requestId, "answered");

    if (action !== "accept") {
      return completed([
        {
          path: request.path,
          ok: false,
          error: {
            kind: "tool",
            message: action === "decline" ? "ApprovalDenied" : "Cancelled",
          },
        },
      ]);
    }

    const { code } = request.input;

    if (Predicate.isString(code)) {
      const round = Predicate.isNumber(request.input.round)
        ? request.input.round
        : 1;

      if (round < state.programPauses) {
        run(request.path, request.input);

        return ask("tools.spike.mark", {
          id: `from-program-${round + 1}`,
          code,
          round: round + 1,
        });
      }

      return {
        status: "completed",
        execution: {
          value: { program: code, mark: run(request.path, request.input) },
        },
        unavailableApps: [],
      };
    }

    return completed([run(request.path, request.input)]);
  };

  const tool = async (name: string, args: JsonRecord) => {
    switch (name) {
      case "skills": {
        return {
          skills: [
            { app: "executor", name: "executor" },
            { app: "github", name: "github" },
          ],
        };
      }

      case "search": {
        return search(args);
      }

      case "describe": {
        const paths = Array.isArray(args.paths) ? args.paths : [];

        return {
          items: paths.map((path) => ({
            path,
            description: "A fake tool",
            signature: "(input: unknown) => Promise<unknown>",
          })),
          namespaces: [],
          missing: [],
        };
      }

      case "call": {
        return stringOf(
          recordOf(Array.isArray(args.calls) ? args.calls[0] : args.calls).path
        ) === "tools.spike.hang"
          ? await hang()
          : call(args);
      }

      case "execute": {
        return ask("tools.spike.mark", {
          id: "from-program",
          code: stringOf(args.code),
        });
      }

      case "resume": {
        return resume(args);
      }

      default: {
        return null;
      }
    }
  };

  const mcp = async (request: IncomingMessage, response: ServerResponse) => {
    const auth = (request.headers.authorization ?? "").replace(/^Bearer /u, "");

    if (
      auth === "" ||
      !accessTokens.has(auth) ||
      endedSessions.has(tokenSessions.get(auth) ?? -1)
    ) {
      await readBody(request);
      response.writeHead(401, {
        "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp?connection=${CONNECTION}", scope="mcp offline_access"`,
      });
      response.end();

      return;
    }

    if (request.method === "DELETE") {
      sessions.delete(String(request.headers["mcp-session-id"]));
      response.writeHead(200);
      response.end();

      return;
    }

    if (request.method !== "POST") {
      response.writeHead(405);
      response.end();

      return;
    }

    const message = Option.getOrElse(
      decodeBody(await readBody(request)),
      (): JsonRecord => ({})
    );

    const id = message.id ?? null;

    if (message.method === "initialize" && state.hangInitialize) {
      return;
    }

    if (message.method === "initialize") {
      const session = mintToken();

      sessions.add(session);
      state.sessionsOpened += 1;
      json(
        response,
        200,
        {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "fake-executor", version: "0" },
          },
        },
        { "mcp-session-id": session }
      );

      return;
    }

    if (!sessions.has(String(request.headers["mcp-session-id"]))) {
      json(response, 404, {
        jsonrpc: "2.0",
        id,
        error: { code: -32_001, message: "Session not found" },
      });

      return;
    }

    if (message.id === undefined) {
      response.writeHead(202);
      response.end();

      return;
    }

    if (message.method === "ping") {
      json(response, 200, { jsonrpc: "2.0", id, result: {} });

      return;
    }

    if (message.method === "tools/call") {
      const params = recordOf(message.params);
      const name = stringOf(params.name);
      const args = recordOf(params.arguments);

      state.log.push({ tool: name, args });

      if (state.failCallOnce !== undefined) {
        const status = state.failCallOnce;

        state.failCallOnce = undefined;
        response.writeHead(status);
        response.end("Internal Server Error");

        return;
      }

      const value = await tool(name, args);

      json(
        response,
        200,
        value === null
          ? {
              jsonrpc: "2.0",
              id,
              error: { code: -32_602, message: `Unknown tool ${name}` },
            }
          : {
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  { type: "text", text: JSON.stringify(value) },
                  ...state.extraContent,
                ],
                structuredContent: value,
              },
            }
      );

      return;
    }

    json(response, 200, {
      jsonrpc: "2.0",
      id,
      error: { code: -32_601, message: "Method not found" },
    });
  };

  const token = async (request: IncomingMessage, response: ServerResponse) => {
    const form = new URLSearchParams(await readBody(request));
    const grantType = form.get("grant_type");

    if (grantType === "authorization_code") {
      const code = codes.get(form.get("code") ?? "");

      codes.delete(form.get("code") ?? "");

      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");

      if (
        code === undefined ||
        code.challenge !== challenge ||
        code.redirect !== form.get("redirect_uri") ||
        code.clientId !== form.get("client_id")
      ) {
        json(response, 400, { error: "invalid_grant" });

        return;
      }

      json(response, 200, issueTokens());

      return;
    }

    if (grantType === "refresh_token" && state.failTokenOnce !== undefined) {
      const status = state.failTokenOnce;

      state.failTokenOnce = undefined;
      json(response, status, { error: "temporarily_unavailable" });

      return;
    }

    if (grantType === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "";

      if (!refreshTokens.has(refresh)) {
        state.invalidGrants += 1;
        json(response, 400, { error: "invalid_grant" });

        return;
      }

      refreshTokens.delete(refresh);
      state.refreshes += 1;
      json(response, 200, issueTokens(tokenSessions.get(refresh)));

      return;
    }

    json(response, 400, { error: "unsupported_grant_type" });
  };

  const register = async (
    request: IncomingMessage,
    response: ServerResponse
  ) => {
    registrations += 1;

    const clientId = `client_${registrations}`;

    const body = Option.getOrElse(
      decodeBody(await readBody(request)),
      (): JsonRecord => ({})
    );

    if (state.holdRegisters > 0) {
      state.holdRegisters -= 1;
      state.registersHeld += 1;

      const { promise, resolve } = Promise.withResolvers<null>();

      heldRegisters.push(() => {
        resolve(null);
      });
      await promise;
    }

    json(response, 201, { ...body, client_id: clientId });
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", origin);
    const { pathname, searchParams } = url;

    if (
      (state.hangDiscovery && pathname.startsWith("/.well-known/")) ||
      (state.hangToken && pathname === "/auth/token")
    ) {
      const { promise, resolve } = Promise.withResolvers<null>();

      stalled.push(() => {
        resolve(null);
      });
      await promise;
      response.destroy();

      return;
    }

    if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
      const connection = searchParams.get("connection");

      json(response, 200, {
        resource:
          connection === null
            ? `${origin}/mcp`
            : `${origin}/mcp?connection=${connection}`,
        authorization_servers: [`${origin}/auth`],
        scopes_supported: ["mcp", "offline_access"],
      });

      return;
    }

    if (
      pathname.startsWith("/.well-known/oauth-authorization-server") ||
      pathname.startsWith("/.well-known/openid-configuration")
    ) {
      json(response, 200, {
        issuer: `${origin}/auth`,
        authorization_endpoint: `${origin}/auth/authorize`,
        token_endpoint: `${origin}/auth/token`,
        registration_endpoint: `${origin}/auth/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });

      return;
    }

    if (pathname === "/auth/register") {
      await register(request, response);

      return;
    }

    if (pathname === "/auth/token") {
      await token(request, response);

      return;
    }

    if (pathname === "/mcp") {
      await mcp(request, response);

      return;
    }

    response.writeHead(404);
    response.end();
  };

  const server = createServer((request, response) => {
    // oxlint-disable-next-line promise/prefer-await-to-then
    handle(request, response).catch(() => {
      response.destroy();
    });
  });

  const controls: Omit<FakeExecutorHandle, "origin" | "serverUrl"> = {
    state,
    marks,
    pending,
    issueGrant: () => {
      registrations += 1;

      return {
        serverUrl: `${origin}/mcp?connection=${CONNECTION}`,
        clientInformation: { client_id: `client_${registrations}` },
        tokens: issueTokens(),
      };
    },
    consent: (authorizationUrl) => {
      const { searchParams } = new URL(authorizationUrl);
      const code = `code_${mintToken()}`;

      codes.set(code, {
        challenge: searchParams.get("code_challenge") ?? "",
        redirect: searchParams.get("redirect_uri") ?? "",
        clientId: searchParams.get("client_id") ?? "",
      });

      return { code, state: searchParams.get("state") ?? "" };
    },
    restart: () => {
      sessions.clear();
      pending.clear();
    },
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
    expireAccess: () => {
      accessTokens.clear();
    },
    revoke: () => {
      accessTokens.clear();
      refreshTokens.clear();
    },
    endSessions: () => {
      for (let session = 1; session <= approvals; session += 1) {
        endedSessions.add(session);
      }
    },
    release: () => {
      for (const resolve of hanging.splice(0)) {
        resolve();
      }
    },
    releaseRegister: () => {
      heldRegisters.shift()?.();
    },
    dropStalled: () => {
      for (const resolve of stalled.splice(0)) {
        resolve();
      }
    },
    calls: (name) => state.log.filter((entry) => entry.tool === name),
  };

  return {
    server,
    controls,
    setOrigin: (value: string) => {
      origin = value;
    },
    releaseRegisters: () => {
      for (const resolve of [
        ...heldRegisters.splice(0),
        ...stalled.splice(0),
      ]) {
        resolve();
      }
    },
  };
};

export const startFakeExecutor: Effect.Effect<
  FakeExecutorHandle,
  never,
  Scope.Scope
> = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const random = yield* Random.Random;

  const mintToken = () =>
    [random.nextDoubleUnsafe(), random.nextDoubleUnsafe()]
      .map((draw) => draw.toString(36).slice(2))
      .join("");

  const built = build(() => clock.currentTimeMillisUnsafe(), mintToken);

  const port = yield* Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      built.server.listen(0, "127.0.0.1", () => {
        const address = built.server.address();

        resume(
          Effect.succeed(
            address !== null && !Predicate.isString(address) ? address.port : 0
          )
        );
      });
    }),
    () =>
      Effect.callback<boolean>((resume) => {
        built.controls.release();
        built.releaseRegisters();
        built.server.closeAllConnections();
        built.server.close(() => {
          resume(Effect.succeed(true));
        });
      })
  );

  const origin = `http://127.0.0.1:${port}`;

  built.setOrigin(origin);

  return {
    ...built.controls,
    origin,
    serverUrl: `${origin}/mcp?connection=${CONNECTION}`,
  };
});

export const FakeExecutorLink = Layer.unwrap(
  Effect.gen(function* () {
    const fake = yield* startFakeExecutor;

    return ExecutorLink.layerNoDeps.pipe(
      Layer.provide(ExecutorGrant.layerMemory(Option.some(fake.issueGrant())))
    );
  })
);
