import path from "node:path";

import { BrainId, DeviceId } from "@cairn/domain/Ids";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";

export const HOSTS_FILE = "hosts.json";

export const CREDENTIALS_FILE = "credentials.json";

export const CREDENTIALS_MODE = 0o600;

export const CONFIG_DIR_MODE = 0o700;

export const HostName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u)
);

export type HostName = typeof HostName.Type;

export const HostEntry = Schema.Struct({
  name: HostName,
  brainId: BrainId,
  url: Schema.String,
  deviceId: Schema.OptionFromNullOr(DeviceId),
  default: Schema.Boolean,
});

export type HostEntry = typeof HostEntry.Type;

export const HostsFile = Schema.Struct({
  hosts: Schema.Array(HostEntry),
});

export type HostsFile = typeof HostsFile.Type;

export const CredentialsFile = Schema.Struct({
  tokens: Schema.Record(Schema.String, Schema.String),
});

export type CredentialsFile = typeof CredentialsFile.Type;

const HostsJson = Schema.fromJsonString(HostsFile);

const CredentialsJson = Schema.fromJsonString(CredentialsFile);

export const HostsStoreFailure = Schema.Literals([
  "io",
  "unreadable",
  "unknown_host",
  "no_hosts",
]);

export type HostsStoreFailure = typeof HostsStoreFailure.Type;

export class HostsStoreError extends Schema.TaggedError<HostsStoreError>()(
  "HostsStoreError",
  {
    message: Schema.String,
    operation: Schema.String,
    reason: HostsStoreFailure,
  }
) {}

export interface HostDraft {
  readonly name: HostName;
  readonly brainId: BrainId;
  readonly url: string;
  readonly deviceId: Option.Option<DeviceId>;
}

export interface HostsStoreOptions {
  readonly configDir: string;
}

export const trimUrl = (url: string): string => url.replace(/\/+$/u, "");

const withDefault = (
  hosts: ReadonlyArray<HostEntry>,
  name: Option.Option<string>
): ReadonlyArray<HostEntry> => {
  const chosen = Option.getOrElse(
    Option.orElse(
      Option.filter(name, (wanted) =>
        hosts.some((host) => host.name === wanted)
      ),
      () =>
        Option.fromUndefinedOr(
          (hosts.find((host) => host.default) ?? hosts[0])?.name
        )
    ),
    () => ""
  );

  return hosts.map((host) => ({ ...host, default: host.name === chosen }));
};

const unreadable = (operation: string, file: string) => () =>
  new HostsStoreError({
    message: `HostsStore could not read ${file}: it is not a Cairn host file. Fix it or move it aside.`,
    operation,
    reason: "unreadable",
  });

const unknownHost = (operation: string, name: string) =>
  new HostsStoreError({
    message: `No paired brain is named ${name}. Run cairn hosts list to see the names.`,
    operation,
    reason: "unknown_host",
  });

export class HostsStore extends Context.Service<
  HostsStore,
  {
    readonly configDir: string;
    readonly hosts: Effect.Effect<ReadonlyArray<HostEntry>, HostsStoreError>;
    find(
      name: string
    ): Effect.Effect<Option.Option<HostEntry>, HostsStoreError>;
    target(
      name: Option.Option<string>
    ): Effect.Effect<HostEntry, HostsStoreError>;
    save(draft: HostDraft): Effect.Effect<HostEntry, HostsStoreError>;
    remove(name: string): Effect.Effect<HostEntry, HostsStoreError>;
    use(name: string): Effect.Effect<HostEntry, HostsStoreError>;
    token(
      brainId: BrainId
    ): Effect.Effect<Option.Option<Redacted.Redacted>, HostsStoreError>;
    setToken(
      brainId: BrainId,
      token: Redacted.Redacted
    ): Effect.Effect<void, HostsStoreError>;
  }
>()("cairn/cli/HostsStore") {
  static readonly layerFile = (options: HostsStoreOptions) =>
    Layer.effect(
      HostsStore,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { configDir } = options;
        const hostsPath = path.join(configDir, HOSTS_FILE);
        const credentialsPath = path.join(configDir, CREDENTIALS_FILE);

        const ioFailure = (operation: string, what: string) => () =>
          new HostsStoreError({
            message: `HostsStore could not ${what}. Check that ${configDir} exists and belongs to you.`,
            operation,
            reason: "io",
          });

        const readText = (operation: string, file: string) =>
          Effect.gen(function* () {
            const exists = yield* fs
              .exists(file)
              .pipe(Effect.mapError(ioFailure(operation, `look for ${file}`)));

            if (!exists) {
              return Option.none<string>();
            }

            return Option.some(
              yield* fs
                .readFileString(file)
                .pipe(Effect.mapError(ioFailure(operation, `read ${file}`)))
            );
          });

        const writeAtomically = (
          operation: string,
          file: string,
          text: string,
          mode: number
        ) =>
          Effect.gen(function* () {
            const staged = `${file}.next`;

            yield* fs
              .makeDirectory(configDir, {
                recursive: true,
                mode: CONFIG_DIR_MODE,
              })
              .pipe(
                Effect.mapError(ioFailure(operation, `create ${configDir}`))
              );
            yield* fs
              .writeFileString(staged, text, { mode })
              .pipe(Effect.mapError(ioFailure(operation, `write ${staged}`)));
            yield* fs
              .chmod(staged, mode)
              .pipe(Effect.mapError(ioFailure(operation, `protect ${staged}`)));
            yield* fs
              .rename(staged, file)
              .pipe(Effect.mapError(ioFailure(operation, `replace ${file}`)));
          });

        const readHosts = (operation: string) =>
          Effect.gen(function* () {
            const text = yield* readText(operation, hostsPath);

            if (Option.isNone(text)) {
              return [];
            }

            const file = yield* Schema.decodeEffect(HostsJson)(text.value).pipe(
              Effect.mapError(unreadable(operation, hostsPath))
            );

            return file.hosts;
          });

        const writeHosts = (
          operation: string,
          hosts: ReadonlyArray<HostEntry>
        ) =>
          Effect.gen(function* () {
            const text = yield* Schema.encodeEffect(HostsJson)({ hosts }).pipe(
              Effect.mapError(unreadable(operation, hostsPath))
            );

            yield* writeAtomically(operation, hostsPath, `${text}\n`, 0o600);
          });

        const readTokens = (operation: string) =>
          Effect.gen(function* () {
            const text = yield* readText(operation, credentialsPath);

            if (Option.isNone(text)) {
              return {};
            }

            const file = yield* Schema.decodeEffect(CredentialsJson)(
              text.value
            ).pipe(Effect.mapError(unreadable(operation, credentialsPath)));

            return file.tokens;
          });

        const writeTokens = (
          operation: string,
          tokens: CredentialsFile["tokens"]
        ) =>
          Effect.gen(function* () {
            const text = yield* Schema.encodeEffect(CredentialsJson)({
              tokens,
            }).pipe(Effect.mapError(unreadable(operation, credentialsPath)));

            yield* writeAtomically(
              operation,
              credentialsPath,
              `${text}\n`,
              CREDENTIALS_MODE
            );
          });

        const find = Effect.fn("HostsStore.find")(function* (name: string) {
          const hosts = yield* readHosts("find");

          return Option.fromUndefinedOr(
            hosts.find((host) => host.name === name)
          );
        });

        const target = Effect.fn("HostsStore.target")(function* (
          name: Option.Option<string>
        ) {
          const hosts = yield* readHosts("target");

          if (Option.isSome(name)) {
            const found = hosts.find((host) => host.name === name.value);

            if (found === undefined) {
              return yield* unknownHost("target", name.value);
            }

            return found;
          }

          const fallback = hosts.find((host) => host.default) ?? hosts[0];

          if (fallback === undefined) {
            return yield* new HostsStoreError({
              message:
                "No brain is paired yet. Run cairn pair --url <url> --code <code>, or pass --url.",
              operation: "target",
              reason: "no_hosts",
            });
          }

          return fallback;
        });

        const save = Effect.fn("HostsStore.save")(function* (draft: HostDraft) {
          const hosts = yield* readHosts("save");
          const existing = hosts.find((host) => host.name === draft.name);
          const entry: HostEntry = {
            name: draft.name,
            brainId: draft.brainId,
            url: trimUrl(draft.url),
            deviceId: draft.deviceId,
            default: existing?.default ?? hosts.length === 0,
          };
          const next = withDefault(
            existing === undefined
              ? [...hosts, entry]
              : hosts.map((host) => (host.name === draft.name ? entry : host)),
            Option.none()
          );

          yield* writeHosts("save", next);

          return next.find((host) => host.name === draft.name) ?? entry;
        });

        const remove = Effect.fn("HostsStore.remove")(function* (name: string) {
          const hosts = yield* readHosts("remove");
          const found = hosts.find((host) => host.name === name);

          if (found === undefined) {
            return yield* unknownHost("remove", name);
          }

          const rest = hosts.filter((host) => host.name !== name);

          yield* writeHosts("remove", withDefault(rest, Option.none()));

          if (!rest.some((host) => host.brainId === found.brainId)) {
            const tokens = yield* readTokens("remove");

            if (found.brainId in tokens) {
              yield* writeTokens(
                "remove",
                Object.fromEntries(
                  Object.entries(tokens).filter(
                    ([brainId]) => brainId !== found.brainId
                  )
                )
              );
            }
          }

          return found;
        });

        const use = Effect.fn("HostsStore.use")(function* (name: string) {
          const hosts = yield* readHosts("use");
          const found = hosts.find((host) => host.name === name);

          if (found === undefined) {
            return yield* unknownHost("use", name);
          }

          yield* writeHosts("use", withDefault(hosts, Option.some(name)));

          return { ...found, default: true };
        });

        const token = Effect.fn("HostsStore.token")(function* (
          brainId: BrainId
        ) {
          const tokens = yield* readTokens("token");

          return Option.map(Option.fromUndefinedOr(tokens[brainId]), (value) =>
            Redacted.make(value)
          );
        });

        const setToken = Effect.fn("HostsStore.setToken")(function* (
          brainId: BrainId,
          secret: Redacted.Redacted
        ) {
          const tokens = yield* readTokens("setToken");

          yield* writeTokens("setToken", {
            ...tokens,
            [brainId]: Redacted.value(secret),
          });
        });

        return HostsStore.of({
          configDir,
          hosts: readHosts("hosts"),
          find,
          target,
          save,
          remove,
          use,
          token,
          setToken,
        });
      })
    );
}
