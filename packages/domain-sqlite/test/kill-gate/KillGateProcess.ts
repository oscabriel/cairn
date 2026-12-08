import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

import { Deferred, Duration, Effect, Option, Schema } from "effect";

import {
  CRASH_AT_VARIABLE,
  DATA_DIR_VARIABLE,
  decodeLine,
  LINE_PREFIX,
  PAUSE_AT_VARIABLE,
  PORT_VARIABLE,
} from "./KillGateProtocol.ts";
import type { WorkerRequest } from "./KillGateProtocol.ts";
import type { CrashPoint } from "./SpikePiHarness.ts";

const SLACK = Math.max(1, Number(process.env.CAIRN_TEST_SLACK ?? "1") || 1);

export const testLimit = (millis: number) => Math.ceil(millis * SLACK);

export const within = (millis: number) => Duration.millis(testLimit(millis));

const WORKER = path.join(import.meta.dirname, "KillGateWorker.ts");

const BOOT_WITHIN = within(20_000);

const REPLY_WITHIN = within(20_000);

export interface Ready {
  readonly pid: number;
  readonly port: number;
  readonly pairingCode: string;
}

export interface WorkerProcess {
  readonly ready: Ready;
  readonly baseUrl: string;
  readonly ask: <S extends Schema.Top & { readonly DecodingServices: never }>(
    request: WorkerRequest,
    reply: S
  ) => Effect.Effect<S["Type"]>;
  readonly boundary: Effect.Effect<CrashPoint>;
  readonly sigkill: Effect.Effect<void>;
  readonly output: () => string;
}

export interface WorkerOptions {
  readonly dataDir: string;
  readonly crashAt?: CrashPoint;
  readonly pauseAt?: CrashPoint;
  readonly port?: number;
}

const exited = async (child: ReturnType<typeof spawn>) => {
  if (child.exitCode === null && child.signalCode === null) {
    await once(child, "exit");
  }
};

export const spawnWorker = Effect.fnUntraced(function* (
  options: WorkerOptions
) {
  const child = spawn(process.execPath, [WORKER], {
    env: {
      ...process.env,
      [DATA_DIR_VARIABLE]: options.dataDir,
      ...(options.crashAt === undefined
        ? {}
        : { [CRASH_AT_VARIABLE]: options.crashAt }),
      ...(options.pauseAt === undefined
        ? {}
        : { [PAUSE_AT_VARIABLE]: options.pauseAt }),
      ...(options.port === undefined
        ? {}
        : { [PORT_VARIABLE]: String(options.port) }),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      child.kill("SIGKILL");
      await exited(child);
    })
  );

  const ready = Deferred.makeUnsafe<Ready, string>();
  const boundary = Deferred.makeUnsafe<CrashPoint, string>();
  const replies = new Map<number, Deferred.Deferred<unknown, string>>();
  const log: Array<string> = [];
  let nextId = 0;
  let killed = false;

  createInterface({ input: child.stdout }).on("line", (text) => {
    const line = text.startsWith(LINE_PREFIX)
      ? decodeLine(text.slice(LINE_PREFIX.length))
      : Option.none();

    if (Option.isNone(line)) {
      log.push(text);

      return;
    }

    const { value } = line;

    if (value._tag === "Ready") {
      Deferred.doneUnsafe(ready, Effect.succeed(value));
    } else if (value._tag === "Boundary") {
      Deferred.doneUnsafe(boundary, Effect.succeed(value.point));
    } else if (value._tag === "Reply") {
      const waiting = replies.get(value.id);

      if (waiting !== undefined) {
        Deferred.doneUnsafe(waiting, Effect.succeed(value.value));
      }
    } else {
      const waiting = replies.get(value.id);

      if (waiting !== undefined) {
        Deferred.doneUnsafe(waiting, Effect.fail(value.message));
      }
    }
  });

  createInterface({ input: child.stderr }).on("line", (text) => {
    log.push(text);
  });

  child.on("exit", (code, signal) => {
    const gone = Effect.fail(
      `the worker exited (code ${String(code)}, signal ${String(signal)})${killed ? "" : `:\n${log.join("\n")}`}`
    );

    Deferred.doneUnsafe(ready, gone);
    Deferred.doneUnsafe(boundary, gone);

    for (const waiting of replies.values()) {
      Deferred.doneUnsafe(waiting, gone);
    }
  });

  const booted = yield* Deferred.await(ready).pipe(
    Effect.timeoutOrElse({
      duration: BOOT_WITHIN,
      orElse: () => Effect.fail(`the worker did not boot:\n${log.join("\n")}`),
    }),
    Effect.orDie
  );

  const ask = <S extends Schema.Top & { readonly DecodingServices: never }>(
    request: WorkerRequest,
    reply: S
  ) =>
    Effect.suspend(() => {
      nextId += 1;
      const id = nextId;
      const waiting = Deferred.makeUnsafe<unknown, string>();

      replies.set(id, waiting);
      child.stdin.write(`${JSON.stringify({ id, request })}\n`);

      return Deferred.await(waiting).pipe(
        Effect.timeoutOrElse({
          duration: REPLY_WITHIN,
          orElse: () =>
            Effect.fail(`the worker did not answer ${request._tag} in time`),
        }),
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(reply)(value).pipe(
            Effect.mapError((invalid) => invalid.message)
          )
        ),
        Effect.ensuring(Effect.sync(() => replies.delete(id))),
        Effect.orDie
      );
    });

  const sigkill = Effect.promise(async () => {
    killed = true;
    child.kill("SIGKILL");
    await exited(child);
  }).pipe(
    Effect.flatMap(() =>
      child.signalCode === "SIGKILL"
        ? Effect.void
        : Effect.die(`the worker ended by ${String(child.signalCode)}`)
    )
  );

  return {
    ready: booted,
    baseUrl: `http://127.0.0.1:${booted.port}`,
    ask,
    boundary: Deferred.await(boundary).pipe(
      Effect.timeoutOrElse({
        duration: REPLY_WITHIN,
        orElse: () => Effect.fail("the worker never reached its boundary"),
      }),
      Effect.orDie
    ),
    sigkill,
    output: () => log.join("\n"),
  } satisfies WorkerProcess;
});

export const freePort = Effect.promise(async () => {
  const server = createServer();

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;

  server.close();
  await once(server, "close");

  return port;
});

export const approvalRequestsIn = (domainPath: string, approvalId: string) => {
  const database = new DatabaseSync(domainPath, { readOnly: true });

  try {
    const row = database
      .prepare(
        `SELECT count(*) AS requested FROM alchemy_domain_objects
          WHERE object LIKE '%/' || ? AND key LIKE 'event:%'
            AND json_extract(value, '$.event._tag') = 'ApprovalRequested'`
      )
      .get(approvalId);

    return Number(row?.requested ?? 0);
  } finally {
    database.close();
  }
};
