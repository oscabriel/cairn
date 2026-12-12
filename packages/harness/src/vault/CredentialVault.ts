import path from "node:path";

import {
  AccountId,
  ApprovalId,
  BrainId,
  DeviceId,
  ThreadId,
} from "@cairn/domain/Ids";
import { KEY_PREFIX_MAX_LENGTH } from "@cairn/domain/Types";
import type { KeyPrefix } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Record,
  Redacted,
  Schema,
  SynchronizedRef,
} from "effect";
import { Aead, Digest, SecureRandom } from "effect/crypto";

export const SecretString = Schema.RedactedFromValue(Schema.String);

export type SecretString = typeof SecretString.Type;

export const ApiKeySecret = Schema.TaggedStruct("ApiKey", {
  key: SecretString,
});

export const OAuthSecret = Schema.TaggedStruct("OAuth", {
  accessToken: SecretString,
  refreshToken: SecretString,
  expiresAt: Schema.DateTimeUtcFromMillis,
});

export const ProviderSecret = Schema.Union([ApiKeySecret, OAuthSecret]);

export type ProviderSecret = typeof ProviderSecret.Type;

export const PushSubscriptionSecret = Schema.Struct({
  endpoint: SecretString,
  auth: SecretString,
  p256dh: Schema.String,
});

export type PushSubscriptionSecret = typeof PushSubscriptionSecret.Type;

export const DeviceSecret = Schema.Struct({
  tokenDigest: SecretString,
  keyThumbprint: Schema.OptionFromOptionalKey(Schema.String),
  push: Schema.OptionFromNullOr(PushSubscriptionSecret),
});

export type DeviceSecret = typeof DeviceSecret.Type;

export const ExecutorGrantSecret = Schema.Struct({
  accessToken: SecretString,
  refreshToken: Schema.OptionFromNullOr(SecretString),
  expiresAt: Schema.OptionFromNullOr(Schema.DateTimeUtcFromMillis),
  clientId: Schema.String,
  baseUrl: Schema.String,
  connection: Schema.OptionFromOptionalKey(Schema.String),
});

export type ExecutorGrantSecret = typeof ExecutorGrantSecret.Type;

export const PeerSecret = Schema.Struct({ bearerToken: SecretString });

export type PeerSecret = typeof PeerSecret.Type;

export const VapidKeys = Schema.Struct({
  publicKey: Schema.String,
  privateKey: SecretString,
  subject: Schema.String,
});

export type VapidKeys = typeof VapidKeys.Type;

export const RequestedSecret = Schema.Struct({
  threadId: ThreadId,
  value: SecretString,
  givenAt: Schema.DateTimeUtcFromMillis,
});

export type RequestedSecret = typeof RequestedSecret.Type;

export const VaultContents = Schema.Struct({
  providers: Schema.Record(AccountId, ProviderSecret),
  devices: Schema.Record(DeviceId, DeviceSecret),
  peers: Schema.Record(BrainId, PeerSecret),
  executorGrant: Schema.OptionFromNullOr(ExecutorGrantSecret),
  vapidKeys: Schema.OptionFromNullOr(VapidKeys),
  requestedSecrets: Schema.Record(ApprovalId, RequestedSecret).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({}))
  ),
});

export type VaultContents = typeof VaultContents.Type;

export const EMPTY_VAULT: VaultContents = {
  providers: {},
  devices: {},
  peers: {},
  executorGrant: Option.none(),
  vapidKeys: Option.none(),
  requestedSecrets: {},
};

export const VAULT_FORMAT = "cairn-vault";

export const VAULT_VERSION = 1;

export const VAULT_ALGORITHM = "aes-256-gcm";

export const VAULT_KEY_FILE = "vault.key";

export const VAULT_FILE = "vault.enc";

export const MASTER_KEY_BYTES = 32;

export const NONCE_BYTES = 12;

export const SECRET_FILE_MODE = 0o600;

const KEY_ID_BYTES = 8;

const Envelope = Schema.Struct({
  format: Schema.Literal(VAULT_FORMAT),
  version: Schema.Literal(VAULT_VERSION),
  algorithm: Schema.Literal(VAULT_ALGORITHM),
  keyId: Schema.String,
  nonce: Schema.Uint8ArrayFromBase64,
  ciphertext: Schema.Uint8ArrayFromBase64,
});

const EnvelopeJson = Schema.fromJsonString(Envelope);

const decodeEnvelope = Schema.decodeEffect(EnvelopeJson);

const encodeEnvelope = Schema.encodeEffect(EnvelopeJson);

const ContentsJson = Schema.fromJsonString(VaultContents);

const decodeContents = Schema.decodeEffect(ContentsJson);

const encodeContents = Schema.encodeEffect(ContentsJson);

export const VaultOperation = Schema.Literals(["open_key", "load", "save"]);

export const VaultFailure = Schema.Literals([
  "io",
  "invalid_key",
  "wrong_key",
  "tampered",
  "malformed",
]);

export type VaultFailure = typeof VaultFailure.Type;

export class VaultError extends Schema.TaggedError<VaultError>()("VaultError", {
  message: Schema.String,
  operation: VaultOperation,
  reason: VaultFailure,
  cause: Schema.optional(Schema.Defect()),
}) {}

const SHORT_SECRET_LENGTH = 16;

const SHORT_PREFIX_LENGTH = 4;

const visibleLength = (length: number): number =>
  length <= SHORT_SECRET_LENGTH
    ? Math.min(SHORT_PREFIX_LENGTH, Math.floor(length / 3))
    : KEY_PREFIX_MAX_LENGTH;

export const keyPrefixOf = (
  secret: Redacted.Redacted | string
): Option.Option<typeof KeyPrefix.Type> => {
  const value = Predicate.isString(secret) ? secret : Redacted.value(secret);
  const safe = /^[A-Za-z0-9_-]*/u.exec(value)?.[0] ?? "";
  const prefix = safe.slice(0, visibleLength(value.length));

  return prefix.length === 0 ? Option.none() : Option.some(prefix);
};

const textEncoder = new TextEncoder();

const textDecoder = new TextDecoder();

const additionalData = (keyId: string): Uint8Array =>
  textEncoder.encode(
    `${VAULT_FORMAT}:${VAULT_VERSION}:${VAULT_ALGORITHM}:${keyId}`
  );

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

interface VaultStore {
  readonly load: Effect.Effect<VaultContents, VaultError>;
  save(contents: VaultContents): Effect.Effect<void, VaultError>;
}

const makeService = Effect.fnUntraced(function* (
  store: VaultStore
): Effect.fn.Return<CredentialVault["Service"], VaultError> {
  const ref = yield* SynchronizedRef.make(yield* store.load);

  const read = <A>(f: (contents: VaultContents) => A): Effect.Effect<A> =>
    Effect.map(SynchronizedRef.get(ref), f);

  const write = (
    f: (contents: VaultContents) => VaultContents
  ): Effect.Effect<void, VaultError> =>
    SynchronizedRef.modifyEffect(ref, (current) => {
      const next = f(current);

      return Effect.as(store.save(next), [undefined, next] as const);
    });

  const updateProvider = <E, R>(
    accountId: AccountId,
    f: (
      current: Option.Option<ProviderSecret>
    ) => Effect.Effect<Option.Option<ProviderSecret>, E, R>
  ): Effect.Effect<Option.Option<ProviderSecret>, VaultError | E, R> =>
    SynchronizedRef.modifyEffect(ref, (current) =>
      Effect.gen(function* () {
        const next = yield* f(Record.get(current.providers, accountId));

        const contents: VaultContents = {
          ...current,
          providers: Option.match(next, {
            onNone: () => Record.remove(current.providers, accountId),
            onSome: (secret) =>
              Record.set(current.providers, accountId, secret),
          }),
        };

        yield* store.save(contents);

        return [next, contents] as const;
      })
    );

  const modifyProvider = <E, R>(
    accountId: AccountId,
    f: (
      current: Option.Option<ProviderSecret>
    ) => Effect.Effect<Option.Option<ProviderSecret>, E, R>
  ): Effect.Effect<Option.Option<ProviderSecret>, VaultError | E, R> =>
    SynchronizedRef.modifyEffect(ref, (current) =>
      Effect.gen(function* () {
        const stored = Record.get(current.providers, accountId);
        const next = yield* f(stored);

        if (Option.isNone(next)) {
          return [stored, current] as const;
        }

        const contents: VaultContents = {
          ...current,
          providers: Record.set(current.providers, accountId, next.value),
        };

        yield* store.save(contents);

        return [next, contents] as const;
      })
    );

  return {
    provider: (accountId) =>
      read((contents) => Record.get(contents.providers, accountId)),
    providerAccounts: read((contents) => Record.keys(contents.providers)),
    setProvider: (accountId, secret) =>
      write((contents) => ({
        ...contents,
        providers: Record.set(contents.providers, accountId, secret),
      })),
    updateProvider,
    modifyProvider,
    removeProvider: (accountId) =>
      write((contents) => ({
        ...contents,
        providers: Record.remove(contents.providers, accountId),
      })),
    device: (deviceId) =>
      read((contents) => Record.get(contents.devices, deviceId)),
    setDevice: (deviceId, secret) =>
      write((contents) => ({
        ...contents,
        devices: Record.set(contents.devices, deviceId, secret),
      })),
    modifyDevice: (deviceId, f) =>
      SynchronizedRef.modifyEffect(ref, (current) => {
        const stored = Record.get(current.devices, deviceId);

        if (Option.isNone(stored)) {
          return Effect.succeed([stored, current] as const);
        }

        const next = f(stored.value);
        const contents: VaultContents = {
          ...current,
          devices: Record.set(current.devices, deviceId, next),
        };

        return Effect.as(store.save(contents), [
          Option.some(next),
          contents,
        ] as const);
      }),
    removeDevice: (deviceId) =>
      write((contents) => ({
        ...contents,
        devices: Record.remove(contents.devices, deviceId),
      })),
    peer: (brainId) => read((contents) => Record.get(contents.peers, brainId)),
    setPeer: (brainId, secret) =>
      write((contents) => ({
        ...contents,
        peers: Record.set(contents.peers, brainId, secret),
      })),
    removePeer: (brainId) =>
      write((contents) => ({
        ...contents,
        peers: Record.remove(contents.peers, brainId),
      })),
    executorGrant: read((contents) => contents.executorGrant),
    setExecutorGrant: (grant) =>
      write((contents) => ({ ...contents, executorGrant: Option.some(grant) })),
    clearExecutorGrant: write((contents) => ({
      ...contents,
      executorGrant: Option.none(),
    })),
    vapidKeys: read((contents) => contents.vapidKeys),
    setVapidKeys: (keys) =>
      write((contents) => ({ ...contents, vapidKeys: Option.some(keys) })),
    requestedSecret: (approvalId) =>
      read((contents) => Record.get(contents.requestedSecrets, approvalId)),
    requestedSecretIds: read((contents) =>
      Record.keys(contents.requestedSecrets)
    ),
    putRequestedSecret: (approvalId, secret) =>
      write((contents) => ({
        ...contents,
        requestedSecrets: Record.set(
          contents.requestedSecrets,
          approvalId,
          secret
        ),
      })),
    removeRequestedSecret: (approvalId) =>
      write((contents) => ({
        ...contents,
        requestedSecrets: Record.remove(contents.requestedSecrets, approvalId),
      })),
  };
});

export interface VaultFileOptions {
  readonly dataDir: string;
  readonly masterKey?: Redacted.Redacted<Uint8Array>;
}

const ioError =
  (operation: typeof VaultOperation.Type, message: string) =>
  (cause: unknown) =>
    new VaultError({ message, operation, reason: "io", cause });

const makeFileStore = Effect.fnUntraced(function* (options: VaultFileOptions) {
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const aead = yield* Aead.Aead;
  const digest = yield* Digest.Digest;

  const keyFile = path.join(options.dataDir, VAULT_KEY_FILE);
  const vaultFile = path.join(options.dataDir, VAULT_FILE);

  const syncDirectory = (directory: string) =>
    Effect.scoped(
      Effect.flatMap(fs.open(directory, { flag: "r" }), (handle) => handle.sync)
    ).pipe(Effect.ignore);

  const writeAtomically = Effect.fnUntraced(function* (
    target: string,
    bytes: Uint8Array
  ) {
    const suffix = hex(yield* random.randomBytes(6));
    const temporary = `${target}.${suffix}.tmp`;

    yield* Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fs.open(temporary, {
            flag: "wx",
            mode: SECRET_FILE_MODE,
          });

          yield* file.writeAll(bytes);
          yield* file.sync;
        })
      );

      yield* fs.chmod(temporary, SECRET_FILE_MODE);
      yield* fs.rename(temporary, target);
    }).pipe(
      Effect.tapError(() =>
        fs.remove(temporary, { force: true }).pipe(Effect.ignore)
      )
    );

    yield* syncDirectory(path.dirname(target));
  });

  yield* fs
    .makeDirectory(options.dataDir, { recursive: true, mode: 0o700 })
    .pipe(
      Effect.mapError(
        ioError(
          "open_key",
          `CredentialVault could not create its data directory ${options.dataDir}. Check that the brain may write there.`
        )
      )
    );

  const keyBytes = yield* Option.match(
    Option.fromUndefinedOr(options.masterKey),
    {
      onSome: (key) => Effect.succeed(Redacted.value(key)),
      onNone: () =>
        Effect.gen(function* () {
          if (yield* fs.exists(keyFile)) {
            return yield* fs.readFile(keyFile);
          }

          if (yield* fs.exists(vaultFile)) {
            return yield* new VaultError({
              message: `CredentialVault found ${vaultFile} but no ${VAULT_KEY_FILE} beside it. Restore the key the vault was written with; no new key was made and nothing was overwritten.`,
              operation: "open_key",
              reason: "wrong_key",
            });
          }

          const fresh = yield* random.randomBytes(MASTER_KEY_BYTES);

          yield* writeAtomically(keyFile, fresh);

          return fresh;
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof VaultError
              ? cause
              : ioError(
                  "open_key",
                  `CredentialVault could not read or create its master key at ${keyFile}. Check the file's owner and mode (0600).`
                )(cause)
          )
        ),
    }
  );

  if (keyBytes.length !== MASTER_KEY_BYTES) {
    return yield* new VaultError({
      message: `CredentialVault's master key must be ${MASTER_KEY_BYTES} bytes. Restore the original ${VAULT_KEY_FILE}; the vault is left untouched.`,
      operation: "open_key",
      reason: "invalid_key",
    });
  }

  const key = yield* Aead.key(Aead.aes256Gcm, keyBytes).pipe(
    Effect.mapError(
      (cause) =>
        new VaultError({
          message:
            "CredentialVault could not use its master key. Restore the original key; the vault is left untouched.",
          operation: "open_key",
          reason: "invalid_key",
          cause,
        })
    )
  );

  const keyId = hex(
    (yield* digest.digest(Digest.sha256, keyBytes)).slice(0, KEY_ID_BYTES)
  );

  const aad = additionalData(keyId);

  const load = Effect.gen(function* () {
    const present = yield* fs
      .exists(vaultFile)
      .pipe(
        Effect.mapError(
          ioError("load", `CredentialVault could not check ${vaultFile}.`)
        )
      );

    if (!present) {
      return EMPTY_VAULT;
    }

    const raw = yield* fs
      .readFileString(vaultFile)
      .pipe(
        Effect.mapError(
          ioError(
            "load",
            `CredentialVault could not read ${vaultFile}. Check its owner and mode (0600).`
          )
        )
      );

    const envelope = yield* decodeEnvelope(raw).pipe(
      Effect.mapError(
        (cause) =>
          new VaultError({
            message: `CredentialVault found ${vaultFile} but it is not a vault envelope. Restore it from a backup; nothing was overwritten.`,
            operation: "load",
            reason: "malformed",
            cause,
          })
      )
    );

    if (envelope.keyId !== keyId) {
      return yield* new VaultError({
        message: `CredentialVault's master key does not match ${vaultFile}. Restore the key the vault was written with; nothing was overwritten.`,
        operation: "load",
        reason: "wrong_key",
      });
    }

    const plaintext = yield* aead
      .decrypt(key, envelope.ciphertext, { nonce: envelope.nonce, aad })
      .pipe(
        Effect.mapError(
          (cause) =>
            new VaultError({
              message: `CredentialVault could not authenticate ${vaultFile}: it was altered or corrupted. Restore it from a backup; nothing was overwritten.`,
              operation: "load",
              reason: "tampered",
              cause,
            })
        )
      );

    return yield* decodeContents(textDecoder.decode(plaintext)).pipe(
      Effect.mapError(
        (cause) =>
          new VaultError({
            message: `CredentialVault decrypted ${vaultFile} but could not read its records. Restore it from a backup; nothing was overwritten.`,
            operation: "load",
            reason: "malformed",
            cause,
          })
      )
    );
  });

  const save = Effect.fnUntraced(
    function* (contents: VaultContents) {
      const plaintext = textEncoder.encode(yield* encodeContents(contents));
      const nonce = yield* random.randomBytes(NONCE_BYTES);
      const ciphertext = yield* aead.encrypt(key, plaintext, { nonce, aad });

      const envelope = yield* encodeEnvelope({
        format: VAULT_FORMAT,
        version: VAULT_VERSION,
        algorithm: VAULT_ALGORITHM,
        keyId,
        nonce,
        ciphertext,
      });

      yield* writeAtomically(vaultFile, textEncoder.encode(envelope));
    },
    Effect.mapError(
      ioError(
        "save",
        "CredentialVault could not save its records. The previous vault file is unchanged; retry the change."
      )
    )
  );

  return { load, save } satisfies VaultStore;
});

export class CredentialVault extends Context.Service<
  CredentialVault,
  {
    provider(
      accountId: AccountId
    ): Effect.Effect<Option.Option<ProviderSecret>>;
    readonly providerAccounts: Effect.Effect<ReadonlyArray<AccountId>>;
    setProvider(
      accountId: AccountId,
      secret: ProviderSecret
    ): Effect.Effect<void, VaultError>;
    updateProvider<E, R>(
      accountId: AccountId,
      f: (
        current: Option.Option<ProviderSecret>
      ) => Effect.Effect<Option.Option<ProviderSecret>, E, R>
    ): Effect.Effect<Option.Option<ProviderSecret>, VaultError | E, R>;
    modifyProvider<E, R>(
      accountId: AccountId,
      f: (
        current: Option.Option<ProviderSecret>
      ) => Effect.Effect<Option.Option<ProviderSecret>, E, R>
    ): Effect.Effect<Option.Option<ProviderSecret>, VaultError | E, R>;
    removeProvider(accountId: AccountId): Effect.Effect<void, VaultError>;
    device(deviceId: DeviceId): Effect.Effect<Option.Option<DeviceSecret>>;
    setDevice(
      deviceId: DeviceId,
      secret: DeviceSecret
    ): Effect.Effect<void, VaultError>;
    modifyDevice(
      deviceId: DeviceId,
      f: (current: DeviceSecret) => DeviceSecret
    ): Effect.Effect<Option.Option<DeviceSecret>, VaultError>;
    removeDevice(deviceId: DeviceId): Effect.Effect<void, VaultError>;
    peer(brainId: BrainId): Effect.Effect<Option.Option<PeerSecret>>;
    setPeer(
      brainId: BrainId,
      secret: PeerSecret
    ): Effect.Effect<void, VaultError>;
    removePeer(brainId: BrainId): Effect.Effect<void, VaultError>;
    readonly executorGrant: Effect.Effect<Option.Option<ExecutorGrantSecret>>;
    setExecutorGrant(
      grant: ExecutorGrantSecret
    ): Effect.Effect<void, VaultError>;
    readonly clearExecutorGrant: Effect.Effect<void, VaultError>;
    readonly vapidKeys: Effect.Effect<Option.Option<VapidKeys>>;
    setVapidKeys(keys: VapidKeys): Effect.Effect<void, VaultError>;
    requestedSecret(
      approvalId: ApprovalId
    ): Effect.Effect<Option.Option<RequestedSecret>>;
    readonly requestedSecretIds: Effect.Effect<ReadonlyArray<ApprovalId>>;
    putRequestedSecret(
      approvalId: ApprovalId,
      secret: RequestedSecret
    ): Effect.Effect<void, VaultError>;
    removeRequestedSecret(
      approvalId: ApprovalId
    ): Effect.Effect<void, VaultError>;
  }
>()("cairn/harness/vault/CredentialVault") {
  static readonly layerFileNoDeps = (options: VaultFileOptions) =>
    Layer.effect(
      CredentialVault,
      Effect.flatMap(makeFileStore(options), makeService)
    );

  static readonly layerFile = (options: VaultFileOptions) =>
    CredentialVault.layerFileNoDeps(options).pipe(
      Layer.provide(Aead.layerWebCrypto),
      Layer.provide(
        Layer.mergeAll(
          SecureRandom.layerWebCrypto,
          Digest.layerWebCrypto,
          NodeServices.layer
        )
      )
    );

  static readonly layerMemory = Layer.effect(
    CredentialVault,
    makeService({ load: Effect.succeed(EMPTY_VAULT), save: () => Effect.void })
  );
}
