import { homedir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import {
  Array as Arr,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const PorchUrl = Schema.String.check(Schema.isPattern(/^https:\/\//u));

export const PublishReceipt = Schema.Struct({
  changed: Schema.Boolean,
  hash: Schema.String.check(Schema.isMinLength(1)),
  path: Schema.String,
  url: PorchUrl,
});

export type PublishReceipt = typeof PublishReceipt.Type;

export const AddReceipt = Schema.Struct({
  name: Schema.String,
  reloaded: Schema.Boolean,
  url: PorchUrl,
});

export type AddReceipt = typeof AddReceipt.Type;

export const RemoveReceipt = Schema.Struct({
  removed: Schema.String,
  reloaded: Schema.Boolean,
});

export type RemoveReceipt = typeof RemoveReceipt.Type;

export const ApplyReceipt = Schema.Struct({
  applied: Schema.Int,
  reloaded: Schema.Boolean,
});

export type ApplyReceipt = typeof ApplyReceipt.Type;

export const PorchKind = Schema.Literals([
  "dev",
  "service",
  "static",
  "artifacts",
]);

export type PorchKind = typeof PorchKind.Type;

export const PorchRow = Schema.Struct({
  kind: PorchKind,
  name: Schema.String,
  state: Schema.String,
  url: PorchUrl,
});

export type PorchRow = typeof PorchRow.Type;

export const DoctorCheck = Schema.Struct({
  name: Schema.String,
  ok: Schema.Boolean,
  detail: Schema.String,
});

export type DoctorCheck = typeof DoctorCheck.Type;

export const PorchMachine = Schema.Struct({
  domain: Schema.String.check(Schema.isMinLength(1)),
  artifacts: Schema.String.check(Schema.isPattern(/^\//u)),
});

export type PorchMachine = typeof PorchMachine.Type;

const ErrorBody = Schema.Struct({
  error: Schema.Struct({ code: Schema.String, message: Schema.String }),
});

const decodeJson = <S extends Schema.Top>(schema: S) =>
  Schema.decodeEffect(Schema.fromJsonString(schema));

const decodePublish = decodeJson(PublishReceipt);

const decodeAdd = decodeJson(AddReceipt);

const decodeRemove = decodeJson(RemoveReceipt);

const decodeApply = decodeJson(ApplyReceipt);

const decodeRows = decodeJson(Schema.Array(PorchRow));

const decodeDoctor = decodeJson(Schema.Array(DoctorCheck));

const decodeMachine = decodeJson(PorchMachine);

const decodeConfigHome = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^\//u))
);

const decodeErrorBody = Schema.decodeOption(Schema.fromJsonString(ErrorBody));

export const PorchErrorReason = Schema.Literals([
  "exists",
  "reserved",
  "missing",
  "invalid-name",
  "proxy-refused",
  "no-config",
  "busy",
  "no-port",
  "other",
  "unavailable",
  "timeout",
  "crashed",
  "bad-receipt",
  "bad-input",
]);

export type PorchErrorReason = typeof PorchErrorReason.Type;

const PORCH_CODES: ReadonlyArray<PorchErrorReason> = [
  "exists",
  "reserved",
  "missing",
  "invalid-name",
  "proxy-refused",
  "no-config",
  "busy",
  "no-port",
];

const reasonOfCode = (code: string): PorchErrorReason =>
  Option.getOrElse(
    Arr.findFirst(PORCH_CODES, (known) => known === code),
    (): PorchErrorReason => "other"
  );

export class PorchError extends Schema.TaggedError<PorchError>()("PorchError", {
  message: Schema.String,
  operation: Schema.String,
  reason: PorchErrorReason,
  porchCode: Schema.OptionFromNullOr(Schema.String),
  detail: Schema.String,
  retryable: Schema.Boolean,
  cause: Schema.optional(Schema.Defect()),
}) {}

const RETRYABLE: ReadonlySet<PorchErrorReason> = new Set<PorchErrorReason>([
  "busy",
  "timeout",
  "unavailable",
]);

const NOT_IDEMPOTENT: ReadonlySet<string> = new Set(["add", "rm"]);

const retryableOf = (operation: string, reason: PorchErrorReason) =>
  RETRYABLE.has(reason) &&
  !(reason === "timeout" && NOT_IDEMPOTENT.has(operation));

export const porchRefusal = (
  operation: string,
  code: string,
  detail: string
): PorchError => {
  const reason = reasonOfCode(code);

  return new PorchError({
    message: `porch ${operation} refused (${code}): ${detail}`,
    operation,
    reason,
    porchCode: Option.some(code),
    detail,
    retryable: retryableOf(operation, reason),
  });
};

export const cairnFailure = (
  operation: string,
  reason: PorchErrorReason,
  message: string,
  detail: string,
  cause: Option.Option<unknown>
) =>
  new PorchError({
    message,
    operation,
    reason,
    porchCode: Option.none(),
    detail,
    retryable: retryableOf(operation, reason),
    cause: Option.getOrUndefined(cause),
  });

export interface PorchInvocation {
  readonly bin: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeout: Duration.Duration;
}

export const PorchSettings = Context.Reference<PorchInvocation>(
  "cairn/server/reach/PorchSettings",
  {
    defaultValue: () => ({
      bin: "porch",
      env: {},
      timeout: Duration.seconds(60),
    }),
  }
);

const STDERR_TAIL_CHARS = 2000;

const tail = (text: string) =>
  (text.length <= STDERR_TAIL_CHARS
    ? text
    : text.slice(-STDERR_TAIL_CHARS)
  ).trim();

const childEnv = (extra: Readonly<Record<string, string>>) => ({
  ...Object.fromEntries(
    Object.keys(process.env)
      .filter((name) => name.startsWith("CAIRN_"))
      .map((name) => [name, undefined])
  ),
  ...extra,
});

const PORCH_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

const PROJECT_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

const LOOPBACK_UPSTREAM = /^http:\/\/127\.0\.0\.1:(?<port>\d{1,5})$/u;

const badInput = (operation: string, detail: string) =>
  cairnFailure(
    operation,
    "bad-input",
    `porch ${operation} was not run: ${detail}`,
    detail,
    Option.none()
  );

export const checkPublish = (source: string, project: string) => {
  if (!path.isAbsolute(source)) {
    return Option.some(
      badInput("publish", `the source ${source} is not an absolute path.`)
    );
  }

  if (!PROJECT_SLUG.test(project) || project.includes("..")) {
    return Option.some(
      badInput(
        "publish",
        `the project ${project} is not a slug (lowercase letters, digits, ".", "_" and "-", starting with a letter or digit).`
      )
    );
  }

  return Option.none<PorchError>();
};

export const checkName = (operation: string, name: string) =>
  PORCH_NAME.test(name)
    ? Option.none<PorchError>()
    : Option.some(
        badInput(
          operation,
          `${name} is not one DNS label (lowercase a-z, 0-9 and -, up to 63 characters).`
        )
      );

const PORTAL_NAME = /^[a-z0-9-]+--[a-z0-9-]+$/u;

export const checkPortalName = (name: string) =>
  Option.orElse(checkName("add", name), () =>
    PORTAL_NAME.test(name)
      ? Option.none<PorchError>()
      : Option.some(
          badInput(
            "add",
            `${name} is not a portal name (<branch>--<project>); the owner-only guard covers only names with "--", so any other name would be open to the whole tailnet.`
          )
        )
  );

export const checkUpstream = (upstream: string) => {
  const port = Number(LOOPBACK_UPSTREAM.exec(upstream)?.groups?.port ?? "0");

  return port >= 1 && port <= 65_535
    ? Option.none<PorchError>()
    : Option.some(
        badInput(
          "add",
          `the upstream ${upstream} is not http://127.0.0.1:<port>.`
        )
      );
};

const refuseWith = (refusal: Option.Option<PorchError>) =>
  Option.match(refusal, {
    onNone: () => Effect.void,
    onSome: (error) => Effect.fail(error),
  });

export class PorchClient extends Context.Service<
  PorchClient,
  {
    readonly version: Effect.Effect<string, PorchError>;
    readonly machine: Effect.Effect<PorchMachine, PorchError>;
    publish(
      source: string,
      project: string
    ): Effect.Effect<PublishReceipt, PorchError>;
    add(name: string, upstream: string): Effect.Effect<AddReceipt, PorchError>;
    remove(name: string): Effect.Effect<RemoveReceipt, PorchError>;
    readonly list: Effect.Effect<ReadonlyArray<PorchRow>, PorchError>;
    readonly apply: Effect.Effect<ApplyReceipt, PorchError>;
    readonly doctor: Effect.Effect<ReadonlyArray<DoctorCheck>, PorchError>;
  }
>()("cairn/server/reach/PorchClient") {
  static readonly layerNoDeps = Layer.effect(
    PorchClient,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const settings = yield* PorchSettings;
      const defaultConfigHome = path.join(homedir(), ".config");

      const ambientConfigHome = Option.getOrElse(
        decodeConfigHome(process.env.XDG_CONFIG_HOME),
        () => defaultConfigHome
      );

      const configHome =
        settings.env.XDG_CONFIG_HOME ??
        (settings.env.HOME === undefined
          ? ambientConfigHome
          : path.join(settings.env.HOME, ".config"));

      const configFile = path.join(configHome, "porchlight", "config.json");

      const env = childEnv({ ...settings.env, XDG_CONFIG_HOME: configHome });

      const run = Effect.fn("PorchClient.run")(function* (
        operation: string,
        args: ReadonlyArray<string>
      ) {
        yield* Effect.annotateCurrentSpan({ operation });

        const command = ChildProcess.make(settings.bin, [...args], {
          env,
          extendEnv: true,
          stdin: "ignore",
        });

        return yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(command);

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
          Effect.mapError((cause) =>
            cairnFailure(
              operation,
              "unavailable",
              `porch ${operation} could not start ${settings.bin}: ${cause.message}. Check that porch is installed and on the brain's PATH (ops/wizards/phase-2.sh, the reach stage).`,
              cause.message,
              Option.some(cause)
            )
          ),
          Effect.timeoutOrElse({
            duration: settings.timeout,
            orElse: () =>
              Effect.fail(
                cairnFailure(
                  operation,
                  "timeout",
                  NOT_IDEMPOTENT.has(operation)
                    ? `porch ${operation} stopped after ${Duration.format(settings.timeout)}. It may have finished: run \`porch ls\` to see whether it did before calling ${operation} again.`
                    : `porch ${operation} stopped after ${Duration.format(settings.timeout)}. porch saves its registry only after a reload succeeds; check \`porch ls\`, then retry.`,
                  "",
                  Option.none()
                )
              ),
          })
        );
      });

      const receipt = <A>(
        operation: string,
        args: ReadonlyArray<string>,
        decode: (stdout: string) => Effect.Effect<A, Schema.SchemaError>,
        acceptExit: (exitCode: number) => boolean = (code) => code === 0
      ) =>
        Effect.gen(function* () {
          const result = yield* run(operation, [...args, "--json"]);

          if (result.exitCode !== 0) {
            const refusal = decodeErrorBody(result.stdout);

            if (Option.isSome(refusal)) {
              return yield* porchRefusal(
                operation,
                refusal.value.error.code,
                refusal.value.error.message
              );
            }
          }

          if (!acceptExit(result.exitCode)) {
            const detail = tail(
              result.stderr === "" ? result.stdout : result.stderr
            );

            return yield* cairnFailure(
              operation,
              "crashed",
              `porch ${operation} exited ${String(result.exitCode)} without a refusal: ${detail}`,
              detail,
              Option.none()
            );
          }

          return yield* decode(result.stdout).pipe(
            Effect.mapError((cause) =>
              cairnFailure(
                operation,
                "bad-receipt",
                `porch ${operation} answered output Cairn cannot read (${cause.message}). The porch binary may have changed.`,
                tail(result.stdout),
                Option.some(cause)
              )
            )
          );
        });

      const version = Effect.gen(function* () {
        const result = yield* run("version", ["--version"]);

        if (result.exitCode !== 0) {
          const detail = tail(result.stderr);

          return yield* cairnFailure(
            "version",
            "unavailable",
            `porch --version exited ${String(result.exitCode)}: ${detail}`,
            detail,
            Option.none()
          );
        }

        return result.stdout.trim();
      }).pipe(Effect.withSpan("PorchClient.version"));

      const machine = Effect.gen(function* () {
        const exists = yield* fs
          .exists(configFile)
          .pipe(Effect.orElseSucceed(() => false));

        if (!exists) {
          return yield* porchRefusal(
            "machine",
            "no-config",
            `No machine config at ${configFile}. Run \`porch init\` (ops/wizards/phase-2.sh, the reach stage).`
          );
        }

        const text = yield* fs
          .readFileString(configFile)
          .pipe(
            Effect.mapError((cause) =>
              cairnFailure(
                "machine",
                "unavailable",
                `porch's machine config ${configFile} could not be read: ${cause.message}.`,
                cause.message,
                Option.some(cause)
              )
            )
          );

        return yield* decodeMachine(text).pipe(
          Effect.mapError((cause) =>
            cairnFailure(
              "machine",
              "bad-receipt",
              `porch's machine config ${configFile} has no domain or absolute artifacts folder (${cause.message}).`,
              "",
              Option.some(cause)
            )
          )
        );
      }).pipe(Effect.withSpan("PorchClient.machine"));

      const publish = Effect.fn("PorchClient.publish")(function* (
        source: string,
        project: string
      ) {
        yield* refuseWith(checkPublish(source, project));

        return yield* receipt(
          "publish",
          ["publish", source, "--project", project],
          decodePublish
        );
      });

      const add = Effect.fn("PorchClient.add")(function* (
        name: string,
        upstream: string
      ) {
        yield* refuseWith(checkPortalName(name));
        yield* refuseWith(checkUpstream(upstream));

        return yield* receipt("add", ["add", name, upstream], decodeAdd);
      });

      const remove = Effect.fn("PorchClient.remove")(function* (name: string) {
        yield* refuseWith(checkName("rm", name));

        return yield* receipt("rm", ["rm", name], decodeRemove);
      });

      const list = receipt("ls", ["ls"], decodeRows).pipe(
        Effect.withSpan("PorchClient.list")
      );

      const apply = receipt("apply", ["apply"], decodeApply).pipe(
        Effect.withSpan("PorchClient.apply")
      );

      const doctor = receipt(
        "doctor",
        ["doctor"],
        decodeDoctor,
        (code) => code === 0 || code === 1
      ).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(30),
          orElse: () =>
            Effect.fail(
              cairnFailure(
                "doctor",
                "timeout",
                "porch doctor did not finish within 30 seconds; its DNS or certificate probe hung. Run it by hand to see which.",
                "",
                Option.none()
              )
            ),
        }),
        Effect.withSpan("PorchClient.doctor")
      );

      return PorchClient.of({
        version,
        machine,
        publish,
        add,
        remove,
        list,
        apply,
        doctor,
      });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(NodeServices.layer)
  );
}
