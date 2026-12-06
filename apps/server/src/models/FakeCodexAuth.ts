import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const AUTH_ORIGIN = "https://auth.openai.com";

export const FAKE_ACCOUNT = {
  accountId: "acct_fake_codex",
  email: "owner@example.test",
} as const;

export interface FakeCodexAuthLog {
  codeRequests: number;
  polls: number;
  exchanges: number;
  refreshes: number;
  reuses: number;
  current: string | undefined;
}

export interface FakeCodexAuth {
  readonly base: string;
  readonly fetch: typeof fetch;
  readonly log: FakeCodexAuthLog;
  approve(): void;
  refuseAll(): void;
  close(): Promise<void>;
}

const base64 = (text: string) => Buffer.from(text, "utf-8").toString("base64");

interface AccessClaims {
  readonly "https://api.openai.com/auth": {
    readonly chatgpt_account_id: string;
  };
  readonly "https://api.openai.com/profile": { readonly email: string };
  readonly serial: number;
}

type Answer = Readonly<Record<string, string | number>>;

const jwt = (claims: AccessClaims) =>
  `${base64(JSON.stringify({ alg: "none" }))}.${base64(JSON.stringify(claims))}.fake`;

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Array<Buffer> = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }

  return Buffer.concat(chunks).toString("utf-8");
};

const send = (response: ServerResponse, status: number, body: Answer) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

export const redirectFetch =
  (base: string, realFetch: typeof fetch): typeof fetch =>
  async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);

    return url.startsWith(AUTH_ORIGIN)
      ? await realFetch(`${base}${url.slice(AUTH_ORIGIN.length)}`, init)
      : await realFetch(input, init);
  };

export interface FakeCodexAuthOptions {
  readonly accessSeconds?: number;
  readonly refreshedSeconds?: number;
}

export const startFakeCodexAuth = async (
  options: FakeCodexAuthOptions = {}
): Promise<FakeCodexAuth> => {
  const accessSeconds = options.accessSeconds ?? 3600;
  const refreshedSeconds = options.refreshedSeconds ?? accessSeconds;

  const log: FakeCodexAuthLog = {
    codeRequests: 0,
    polls: 0,
    exchanges: 0,
    refreshes: 0,
    reuses: 0,
    current: undefined,
  };

  let approved = false;
  let refusing = false;
  let serial = 0;
  const rotated = new Set<string>();

  const issue = (lifetime: number) => {
    serial += 1;
    log.current = `rt_${serial}`;

    return {
      access_token: jwt({
        "https://api.openai.com/auth": {
          chatgpt_account_id: FAKE_ACCOUNT.accountId,
        },
        "https://api.openai.com/profile": { email: FAKE_ACCOUNT.email },
        serial,
      }),
      refresh_token: log.current,
      expires_in: lifetime,
    };
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const body = await readBody(request);
    const url = request.url ?? "/";

    if (url === "/api/accounts/deviceauth/usercode") {
      log.codeRequests += 1;
      send(response, 200, {
        device_auth_id: "dev_fake",
        user_code: "FAKE-CODE",
        interval: "1",
      });

      return;
    }

    if (url === "/api/accounts/deviceauth/token") {
      log.polls += 1;

      if (!approved) {
        send(response, 403, { error: "deviceauth_authorization_pending" });

        return;
      }

      send(response, 200, {
        authorization_code: "code_fake",
        code_verifier: "verifier_fake",
      });

      return;
    }

    if (url === "/oauth/token") {
      const form = new URLSearchParams(body);

      if (refusing) {
        send(response, 503, { error: "temporarily_unavailable" });

        return;
      }

      if (form.get("grant_type") === "authorization_code") {
        log.exchanges += 1;

        if (log.current !== undefined) {
          rotated.add(log.current);
        }

        send(response, 200, issue(accessSeconds));

        return;
      }

      if (form.get("grant_type") === "refresh_token") {
        const presented = form.get("refresh_token") ?? "";

        if (presented !== log.current) {
          if (rotated.has(presented)) {
            log.reuses += 1;
          }

          log.current = undefined;
          send(response, 401, { error: "invalid_grant" });

          return;
        }

        log.refreshes += 1;
        rotated.add(presented);
        send(response, 200, issue(refreshedSeconds));

        return;
      }
    }

    send(response, 404, { error: "not_found" });
  };

  const server = createServer((request, response) => {
    void handle(request, response);
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const address = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;

  return {
    base,
    fetch: redirectFetch(base, globalThis.fetch),
    log,
    approve: () => {
      approved = true;
    },
    refuseAll: () => {
      refusing = true;
    },
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
};
