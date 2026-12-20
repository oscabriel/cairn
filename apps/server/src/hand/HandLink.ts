import { createHash } from "node:crypto";
import path from "node:path";

import type { HandConfig } from "@cairn/domain/HandStatus";
import {
  HAND_PROTOCOL,
  readHandLine,
  writeHandOrder,
} from "@cairn/harness/hands/HandWire";
import type { HandLine, HandOrder } from "@cairn/harness/hands/HandWire";
import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Queue,
  Schema,
  Stream,
} from "effect";
import type { Scope } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { bounded, quoted } from "./RemoteShell.ts";

const PROGRAM = path.join(import.meta.dirname, "HandProgram.ts");

const PROGRAM_MISSING = 44;

const STDERR_KEPT = 600;

const PLACE_WITHIN = Duration.seconds(60);

const encoder = new TextEncoder();

export class SshProgram extends Context.Reference<string>(
  "cairn/server/hand/SshProgram",
  { defaultValue: () => "ssh" }
) {}

export class HandQuietLimit extends Context.Reference<Duration.Duration>(
  "cairn/server/hand/HandQuietLimit",
  { defaultValue: () => Duration.seconds(20) }
) {}

export const HandLinkFailure = Schema.Literals([
  "unregistered",
  "removed",
  "unreachable",
  "quiet",
  "closed",
  "no_program",
  "protocol",
]);

export class HandLinkFailed extends Schema.TaggedError<HandLinkFailed>()(
  "HandLinkFailed",
  { reason: HandLinkFailure, detail: Schema.String }
) {}

export interface HandConnection {
  readonly next: Effect.Effect<HandLine, HandLinkFailed>;
  send(order: HandOrder): Effect.Effect<void, HandLinkFailed>;
}

const inShell = (script: string): string => `exec /bin/sh -c ${quoted(script)}`;

const programFile = (hand: HandConfig, hash: string): string =>
  `${hand.home}/hand-${hash}.mts`;

export const serveScript = (hand: HandConfig, hash: string): string =>
  [
    "umask 077",
    `[ -f ${quoted(programFile(hand, hash))} ] || exit ${String(PROGRAM_MISSING)}`,
    `exec ${quoted(hand.runtime)} ${quoted(programFile(hand, hash))} serve ${quoted(hand.home)}`,
  ].join("; ");

export const placeScript = (
  hand: HandConfig,
  hash: string,
  bytes: number
): string => {
  const staged = `${quoted(programFile(hand, hash))}.$$`;

  return [
    "set -e",
    "umask 077",
    `mkdir -p ${quoted(hand.home)}`,
    `cat > ${staged}`,
    `if [ "$(wc -c < ${staged})" -ne ${String(bytes)} ]; then rm -f ${staged}; exit 45; fi`,
    `mv ${staged} ${quoted(programFile(hand, hash))}`,
  ].join("\n");
};

export const sshArgs = (
  host: string,
  script: string,
  connectWithin = Duration.seconds(10)
): ReadonlyArray<string> => [
  "-T",
  "-o",
  "BatchMode=yes",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "UpdateHostKeys=no",
  "-o",
  `ConnectTimeout=${String(Math.ceil(Duration.toSeconds(connectWithin)))}`,
  "-o",
  "ServerAliveInterval=5",
  "-o",
  "ServerAliveCountMax=3",
  "-o",
  "ControlMaster=no",
  "-o",
  "ControlPath=none",
  "-o",
  "ClearAllForwardings=yes",
  "-o",
  "ForwardAgent=no",
  "--",
  host,
  inShell(script),
];

const unreachable = (detail: string) =>
  new HandLinkFailed({ reason: "unreachable", detail });

export class HandLink extends Context.Service<
  HandLink,
  {
    connect(
      hand: HandConfig
    ): Effect.Effect<HandConnection, HandLinkFailed, Scope.Scope>;
  }
>()("cairn/server/hand/HandLink") {
  static readonly layer = Layer.effect(
    HandLink,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const ssh = yield* SshProgram;
      const quietLimit = yield* HandQuietLimit;
      const program = yield* Effect.orDie(fs.readFile(PROGRAM));
      const hash = createHash("sha256")
        .update(program)
        .digest("hex")
        .slice(0, 16);

      const start = (
        hand: HandConfig,
        script: string,
        stdin: Stream.Stream<Uint8Array>
      ) =>
        spawner
          .spawn(
            ChildProcess.make(ssh, [...sshArgs(hand.host, script)], {
              stdin: { stream: stdin, endOnDone: true },
              killSignal: "SIGKILL",
            })
          )
          .pipe(
            Effect.mapError((cause) =>
              unreachable(`ssh could not start: ${cause.message}`)
            )
          );

      const place = Effect.fn("HandLink.place")(
        function* (hand: HandConfig) {
          const handle = yield* start(
            hand,
            bounded(placeScript(hand, hash, program.length), PLACE_WITHIN),
            Stream.make(program)
          );
          const said = yield* handle.stderr.pipe(
            Stream.decodeText(),
            Stream.mkString,
            Effect.orElseSucceed(() => "")
          );
          const code = yield* Effect.mapError(handle.exitCode, (cause) =>
            unreachable(cause.message)
          );

          yield* Number(code) === 0
            ? Effect.logInfo("placed the hand program").pipe(
                Effect.annotateLogs({
                  event: "hand.program_placed",
                  host: hand.host,
                  program: hash,
                })
              )
            : Effect.fail(
                unreachable(
                  `Cairn could not place its program there: ${said.trim().slice(-STDERR_KEPT) || `exit code ${String(code)}`}`
                )
              );
        },
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: PLACE_WITHIN,
          orElse: () =>
            Effect.fail(unreachable("placing Cairn's program took too long")),
        })
      );

      const open = Effect.fn("HandLink.open")(function* (hand: HandConfig) {
        const orders = yield* Queue.unbounded<Uint8Array>();
        const lines = yield* Queue.unbounded<HandLine, HandLinkFailed>();
        const handle = yield* start(
          hand,
          serveScript(hand, hash),
          Stream.fromQueue(orders)
        );
        let said = "";

        yield* handle.stderr.pipe(
          Stream.decodeText(),
          Stream.runForEach((text) =>
            Effect.sync(() => {
              said = `${said}${text}`.slice(-STDERR_KEPT);
            })
          ),
          Effect.ignore,
          Effect.forkScoped
        );
        yield* handle.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.mapEffect((line) =>
            readHandLine(line).pipe(
              Effect.mapError(
                (cause) =>
                  new HandLinkFailed({
                    reason: "protocol",
                    detail: `it sent a line Cairn cannot read: ${cause.message.slice(0, 300)}`,
                  })
              )
            )
          ),
          Stream.runForEach((line) => Queue.offer(lines, line)),
          Effect.catchTag("PlatformError", (cause) =>
            Effect.fail(
              new HandLinkFailed({ reason: "closed", detail: cause.message })
            )
          ),
          Effect.andThen(Effect.exit(handle.exitCode)),
          Effect.flatMap((exit) => {
            const code = exit._tag === "Success" ? Number(exit.value) : -1;

            return Effect.fail(
              new HandLinkFailed({
                reason: code === PROGRAM_MISSING ? "no_program" : "closed",
                detail:
                  said.trim() === ""
                    ? `the connection closed (ssh exit code ${String(code)})`
                    : said.trim(),
              })
            );
          }),
          Effect.catchTag("HandLinkFailed", (failed) =>
            Queue.fail(lines, failed)
          ),
          Effect.forkScoped
        );

        const next = Queue.take(lines).pipe(
          Effect.timeoutOrElse({
            duration: quietLimit,
            orElse: () =>
              Effect.fail(
                new HandLinkFailed({
                  reason: "quiet",
                  detail: "it stopped answering",
                })
              ),
          })
        );
        const hello = yield* next;

        if (hello.type !== "hello" || hello.protocol !== HAND_PROTOCOL) {
          return yield* new HandLinkFailed({
            reason: "protocol",
            detail: "its program speaks another protocol",
          });
        }

        return {
          next,
          send: (order) =>
            writeHandOrder(order).pipe(
              Effect.mapError(
                (cause) =>
                  new HandLinkFailed({
                    reason: "protocol",
                    detail: `Cairn could not write an order: ${cause.message}`,
                  })
              ),
              Effect.flatMap((line) =>
                Queue.offer(orders, encoder.encode(`${line}\n`))
              ),
              Effect.asVoid
            ),
        } satisfies HandConnection;
      });

      const connect = Effect.fn("HandLink.connect")(function* (
        hand: HandConfig
      ) {
        return yield* open(hand).pipe(
          Effect.catchIf(
            (failed) => failed.reason === "no_program",
            () => Effect.andThen(place(hand), open(hand))
          )
        );
      });

      return HandLink.of({ connect });
    })
  );
}
