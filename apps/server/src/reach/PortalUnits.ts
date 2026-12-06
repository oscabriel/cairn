import { request } from "node:http";
import { createServer } from "node:net";

import { NodeServices } from "@effect/platform-node";
import { Context, Duration, Effect, Layer, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface UnitSpec {
  readonly unit: string;
  readonly cwd: string;
  readonly command: string;
  readonly env: Readonly<Record<string, string>>;
  readonly lifetime: Duration.Duration;
}

export class PortalUnitError extends Schema.TaggedError<PortalUnitError>()(
  "PortalUnitError",
  {
    message: Schema.String,
    operation: Schema.String,
    unit: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

const DETAIL_CHARS = 1000;

const COMMAND_TIMEOUT = Duration.seconds(20);

const PROBE_TIMEOUT_MS = 2000;

const RUNNING_STATES: ReadonlySet<string> = new Set([
  "active",
  "activating",
  "reloading",
]);

const EXIT_NOT_LOADED = 5;

const commandEnv = () =>
  Object.fromEntries(
    Object.keys(process.env)
      .filter((name) => name.startsWith("CAIRN_"))
      .map((name) => [name, undefined])
  );

export const unitsOfListing = (listing: string): ReadonlyArray<string> =>
  listing
    .split("\n")
    .map((line) => line.trim().split(/\s+/u)[0] ?? "")
    .filter((name) => name.endsWith(".service"))
    .map((name) => name.slice(0, -".service".length));

export const systemdRunArgs = (spec: UnitSpec): ReadonlyArray<string> => [
  "--user",
  "--collect",
  "--quiet",
  `--unit=${spec.unit}`,
  `--working-directory=${spec.cwd}`,
  `--property=RuntimeMaxSec=${String(Math.max(1, Math.floor(Duration.toSeconds(spec.lifetime))))}`,
  "--property=MemoryHigh=2G",
  ...Object.entries(spec.env).map(([key, value]) => `--setenv=${key}=${value}`),
  "--",
  "/bin/sh",
  "-c",
  spec.command,
];

const answersHttp = (port: number, path: string) =>
  Effect.callback<boolean>((resume) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "GET",
        timeout: PROBE_TIMEOUT_MS,
      },
      (response) => {
        response.resume();
        resume(Effect.succeed(true));
      }
    );

    req.on("timeout", () => {
      req.destroy();
    });
    req.on("error", () => {
      resume(Effect.succeed(false));
    });
    req.end();

    return Effect.sync(() => {
      req.destroy();
    });
  });

const bindable = (port: number) =>
  Effect.callback<boolean>((resume) => {
    const server = createServer();

    server.once("error", () => {
      resume(Effect.succeed(false));
    });
    server.listen(port, "127.0.0.1", () => {
      server.close(() => {
        resume(Effect.succeed(true));
      });
    });
  });

const refused = (
  operation: string,
  unit: string,
  result: { readonly exitCode: number; readonly stderr: string }
) => {
  const detail = result.stderr.trim().slice(-DETAIL_CHARS);

  return new PortalUnitError({
    message: `systemd refused ${operation} of ${unit} (exit ${String(result.exitCode)}): ${detail}. Inspect it with systemctl --user status ${unit}.`,
    operation,
    unit,
    detail,
  });
};

export class PortalUnits extends Context.Service<
  PortalUnits,
  {
    start(spec: UnitSpec): Effect.Effect<void, PortalUnitError>;
    isActive(unit: string): Effect.Effect<boolean, PortalUnitError>;
    stop(unit: string): Effect.Effect<void, PortalUnitError>;
    list(prefix: string): Effect.Effect<ReadonlyArray<string>, PortalUnitError>;
    journal(unit: string, lines: number): Effect.Effect<string>;
    portFree(port: number): Effect.Effect<boolean>;
    answers(port: number, path: string): Effect.Effect<boolean>;
  }
>()("cairn/server/reach/PortalUnits") {
  static readonly layerNoDeps = Layer.effect(
    PortalUnits,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const run = (
        operation: string,
        unit: string,
        command: string,
        args: ReadonlyArray<string>
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(command, [...args], {
                env: commandEnv(),
                extendEnv: true,
                stdin: "ignore",
              })
            );

            const [stdout, stderr] = yield* Effect.all(
              [
                Stream.mkString(Stream.decodeText(handle.stdout)),
                Stream.mkString(Stream.decodeText(handle.stderr)),
              ],
              { concurrency: 2 }
            );

            const exitCode = yield* handle.exitCode;

            return { exitCode: Number(exitCode), stdout, stderr };
          })
        ).pipe(
          Effect.mapError(
            (cause) =>
              new PortalUnitError({
                message: `PortalUnits could not run ${command} for ${operation} of ${unit}: ${cause.message}. Check that systemd's user manager is running for this user.`,
                operation,
                unit,
                detail: cause.message,
                cause,
              })
          ),
          Effect.timeoutOrElse({
            duration: COMMAND_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new PortalUnitError({
                  message: `${command} ${operation} of ${unit} did not finish within ${Duration.format(COMMAND_TIMEOUT)}. Inspect it with systemctl --user status ${unit}.`,
                  operation,
                  unit,
                  detail: "",
                })
              ),
          })
        );

      const start = Effect.fn("PortalUnits.start")(function* (spec: UnitSpec) {
        const result = yield* run(
          "start",
          spec.unit,
          "systemd-run",
          systemdRunArgs(spec)
        );

        if (result.exitCode !== 0) {
          return yield* refused("start", spec.unit, result);
        }

        return yield* Effect.void;
      });

      const isActive = Effect.fn("PortalUnits.isActive")(function* (
        unit: string
      ) {
        const result = yield* run("is-active", unit, "systemctl", [
          "--user",
          "is-active",
          `${unit}.service`,
        ]);

        return RUNNING_STATES.has(result.stdout.trim());
      });

      const stop = Effect.fn("PortalUnits.stop")(function* (unit: string) {
        const result = yield* run("stop", unit, "systemctl", [
          "--user",
          "stop",
          `${unit}.service`,
        ]);

        if (result.exitCode !== 0 && result.exitCode !== EXIT_NOT_LOADED) {
          return yield* refused("stop", unit, result);
        }

        return yield* Effect.void;
      });

      const list = Effect.fn("PortalUnits.list")(function* (prefix: string) {
        const result = yield* run("list", `${prefix}*`, "systemctl", [
          "--user",
          "list-units",
          "--all",
          "--plain",
          "--no-legend",
          "--type=service",
          `${prefix}*`,
        ]);

        if (result.exitCode !== 0) {
          return yield* refused("list", `${prefix}*`, result);
        }

        return unitsOfListing(result.stdout).filter((name) =>
          name.startsWith(prefix)
        );
      });

      const journal = (unit: string, lines: number) =>
        run("journal", unit, "journalctl", [
          "--user",
          `--unit=${unit}.service`,
          `--lines=${String(lines)}`,
          "--no-pager",
          "--output=cat",
        ]).pipe(
          Effect.map((result) => result.stdout.trim()),
          Effect.orElseSucceed(() => "")
        );

      return PortalUnits.of({
        start,
        isActive,
        stop,
        list,
        journal,
        portFree: bindable,
        answers: answersHttp,
      });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(NodeServices.layer)
  );
}
