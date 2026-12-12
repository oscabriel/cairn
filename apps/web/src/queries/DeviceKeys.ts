import { DeviceId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SecureRandom, WebCrypto } from "effect/crypto";
import { Base64Url } from "effect/encoding";

export const DEVICE_KEYS_DATABASE = "cairn:device-keys";

export const DEVICE_KEYS_STORE = "keys";

export const PROOF_TYPE = "dpop+jwt";

export const PROOF_ALGORITHM = "ES256";

export const DeviceKeyJwk = Schema.Struct({
  kty: Schema.Literal("EC"),
  crv: Schema.Literal("P-256"),
  x: Schema.String,
  y: Schema.String,
});

export type DeviceKeyJwk = typeof DeviceKeyJwk.Type;

export interface DeviceKey {
  readonly jwk: DeviceKeyJwk;
  readonly privateKey: CryptoKey;
}

export const DeviceKeyOperation = Schema.Literals([
  "create",
  "missing",
  "store",
  "read",
  "sign",
]);

export class DeviceKeyFailed extends Schema.TaggedError<DeviceKeyFailed>()(
  "DeviceKeyFailed",
  { operation: DeviceKeyOperation, cause: Schema.Defect() }
) {}

const decodeJwk = Schema.decodeUnknownOption(DeviceKeyJwk);

const failed =
  (operation: typeof DeviceKeyOperation.Type) =>
  (cause: unknown): DeviceKeyFailed =>
    new DeviceKeyFailed({ operation, cause });

const subtleOf = Effect.flatMap(WebCrypto.WebCrypto, (crypto) =>
  Effect.fromOption(Option.fromNullishOr(crypto.subtle), () =>
    failed("create")(
      "WebCrypto is unavailable: this page is not a secure context"
    )
  )
);

export const createDeviceKey = Effect.gen(function* () {
  const subtle = yield* subtleOf;
  const pair = yield* Effect.tryPromise({
    try: async () =>
      await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
        "sign",
        "verify",
      ]),
    catch: failed("create"),
  });
  const exported = yield* Effect.tryPromise({
    try: async () => await subtle.exportKey("jwk", pair.publicKey),
    catch: failed("create"),
  });
  const jwk = decodeJwk({
    kty: exported.kty,
    crv: exported.crv,
    x: exported.x,
    y: exported.y,
  });

  if (Option.isNone(jwk) || pair.privateKey.extractable) {
    return yield* failed("create")("the device key is not a private P-256 key");
  }

  return { jwk: jwk.value, privateKey: pair.privateKey } satisfies DeviceKey;
});

export interface DeviceKeyStoreShape {
  readonly persistent: boolean;
  find(
    deviceId: DeviceId
  ): Effect.Effect<Option.Option<DeviceKey>, DeviceKeyFailed>;
  keep(
    deviceId: DeviceId,
    key: DeviceKey
  ): Effect.Effect<DeviceKey, DeviceKeyFailed>;
  forget(deviceId: DeviceId): Effect.Effect<void>;
}

export const UNKEPT_DEVICE_KEYS: DeviceKeyStoreShape = {
  persistent: false,
  find: () => Effect.succeedNone,
  keep: (_, key) => Effect.succeed(key),
  forget: () => Effect.void,
};

export const DeviceKeyStore = Context.Reference<DeviceKeyStoreShape>(
  "cairn/web/queries/DeviceKeys/DeviceKeyStore",
  { defaultValue: () => UNKEPT_DEVICE_KEYS }
);

export const memoryDeviceKeys = (): DeviceKeyStoreShape => {
  const kept = new Map<DeviceId, DeviceKey>();

  return {
    persistent: true,
    find: (deviceId) =>
      Effect.sync(() => Option.fromUndefinedOr(kept.get(deviceId))),
    keep: (deviceId, key) =>
      Effect.sync(() => {
        const existing = kept.get(deviceId);

        if (existing !== undefined) {
          return existing;
        }

        kept.set(deviceId, key);

        return key;
      }),
    forget: (deviceId) =>
      Effect.sync(() => {
        kept.delete(deviceId);
      }),
  };
};

const requestOf = <A>(
  operation: typeof DeviceKeyOperation.Type,
  start: () => IDBRequest<A>
): Effect.Effect<A, DeviceKeyFailed> =>
  Effect.callback<A, DeviceKeyFailed>((resume) => {
    const request = Option.liftThrowable(start)();

    if (Option.isNone(request)) {
      resume(Effect.fail(failed(operation)("IndexedDB refused the request")));

      return;
    }

    const { transaction } = request.value;

    if (transaction !== null && transaction.mode === "readwrite") {
      transaction.addEventListener("complete", () => {
        resume(Effect.succeed(request.value.result));
      });
      transaction.addEventListener("abort", () => {
        resume(Effect.fail(failed(operation)(transaction.error)));
      });
    } else {
      request.value.addEventListener("success", () => {
        resume(Effect.succeed(request.value.result));
      });
    }
    request.value.addEventListener("error", () => {
      resume(Effect.fail(failed(operation)(request.value.error)));
    });
  });

const openDatabase = (factory: IDBFactory) =>
  Effect.callback<IDBDatabase, DeviceKeyFailed>((resume) => {
    const opened = Option.liftThrowable(() =>
      factory.open(DEVICE_KEYS_DATABASE, 1)
    )();

    if (Option.isNone(opened)) {
      resume(Effect.fail(failed("read")("IndexedDB would not open")));

      return;
    }

    opened.value.addEventListener("upgradeneeded", () => {
      opened.value.result.createObjectStore(DEVICE_KEYS_STORE);
    });
    opened.value.addEventListener("success", () => {
      resume(Effect.succeed(opened.value.result));
    });
    opened.value.addEventListener("error", () => {
      resume(Effect.fail(failed("read")(opened.value.error)));
    });
  });

const StoredKey = Schema.Struct({ jwk: DeviceKeyJwk });

const decodeStored = Schema.decodeUnknownOption(StoredKey);

const keyOfStored = (value: unknown): Option.Option<DeviceKey> =>
  Option.flatMap(decodeStored(value), (stored) => {
    const privateKey: unknown =
      value !== null && typeof value === "object" && "privateKey" in value
        ? value.privateKey
        : undefined;

    return privateKey instanceof globalThis.CryptoKey && !privateKey.extractable
      ? Option.some({ jwk: stored.jwk, privateKey })
      : Option.none();
  });

export const indexedDbDeviceKeys = (
  factory: IDBFactory
): DeviceKeyStoreShape => {
  const database = Effect.acquireRelease(openDatabase(factory), (db) =>
    Effect.sync(() => {
      db.close();
    })
  );
  const store = (mode: IDBTransactionMode) =>
    Effect.flatMap(database, (db) =>
      Effect.try({
        try: () =>
          db
            .transaction(DEVICE_KEYS_STORE, mode)
            .objectStore(DEVICE_KEYS_STORE),
        catch: failed(mode === "readonly" ? "read" : "store"),
      })
    );

  const find = (deviceId: DeviceId) =>
    Effect.gen(function* () {
      const keys = yield* store("readonly");
      const value = yield* requestOf<unknown>("read", () => keys.get(deviceId));

      return keyOfStored(value);
    }).pipe(Effect.scoped);

  return {
    persistent: true,
    find,
    keep: (deviceId, key) =>
      Effect.gen(function* () {
        const keys = yield* store("readwrite");
        const added = yield* requestOf("store", () =>
          keys.add({ jwk: key.jwk, privateKey: key.privateKey }, deviceId)
        ).pipe(Effect.option);

        if (Option.isSome(added)) {
          return key;
        }

        const existing = yield* find(deviceId);

        return yield* Effect.fromOption(existing, () =>
          failed("store")("the device key was not stored")
        );
      }).pipe(Effect.scoped),
    forget: (deviceId) =>
      Effect.gen(function* () {
        const keys = yield* store("readwrite");

        yield* requestOf("store", () => keys.delete(deviceId));
      }).pipe(
        Effect.scoped,
        Effect.catchTag("DeviceKeyFailed", (refused) =>
          Effect.logWarning(
            "DeviceKeys: could not forget a device key",
            refused
          )
        )
      ),
  };
};

export const layerBrowserDeviceKeys = Layer.sync(DeviceKeyStore, () =>
  "indexedDB" in globalThis &&
  "CryptoKey" in globalThis &&
  globalThis.crypto?.subtle !== undefined
    ? indexedDbDeviceKeys(globalThis.indexedDB)
    : UNKEPT_DEVICE_KEYS
);

export const storageIdFor = (deviceId: DeviceId): DeviceId => {
  const fingerprint =
    /^dev-[a-f0-9]{16}:(?<fingerprint>[A-Za-z0-9_-]{43})$/u.exec(deviceId)
      ?.groups?.fingerprint;

  return fingerprint === undefined
    ? deviceId
    : DeviceId.make(`key-${fingerprint}`);
};

export const storageIdOfKey = Effect.fnUntraced(function* (key: DeviceKey) {
  const { x, y } = key.jwk;
  const fingerprint = yield* tokenHashOf(
    `{"crv":"P-256","kty":"EC","x":"${x}","y":"${y}"}`
  );

  return DeviceId.make(`key-${fingerprint}`);
});

const encoder = new TextEncoder();

const segment = (value: unknown): string =>
  Base64Url.encode(encoder.encode(JSON.stringify(value)));

export interface ProofRequest {
  readonly method: string;
  readonly url: string;
  readonly token: Option.Option<string>;
  readonly nowSeconds: number;
}

export const proofTargetOf = (url: string): Option.Option<string> =>
  Option.map(
    Option.liftThrowable(() => new URL(url))(),
    (parsed) => `${parsed.origin}${parsed.pathname}`
  );

export const tokenHashOf = Effect.fnUntraced(function* (token: string) {
  const subtle = yield* subtleOf;
  const digest = yield* Effect.tryPromise({
    try: async () => await subtle.digest("SHA-256", encoder.encode(token)),
    catch: failed("sign"),
  });

  return Base64Url.encode(new Uint8Array(digest));
});

export const signProof = Effect.fnUntraced(function* (
  key: DeviceKey,
  request: ProofRequest
) {
  const subtle = yield* subtleOf;
  const htu = proofTargetOf(request.url);

  if (Option.isNone(htu)) {
    return yield* failed("sign")(`cannot prove a request to ${request.url}`);
  }

  const ath = Option.isSome(request.token)
    ? { ath: yield* tokenHashOf(request.token.value) }
    : {};
  const signingInput = `${segment({
    typ: PROOF_TYPE,
    alg: PROOF_ALGORITHM,
    jwk: key.jwk,
  })}.${segment({
    jti: SecureRandom.uuidV4Unsafe(),
    htm: request.method.toUpperCase(),
    htu: htu.value,
    iat: request.nowSeconds,
    ...ath,
  })}`;
  const signature = yield* Effect.tryPromise({
    try: async () =>
      await subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key.privateKey,
        encoder.encode(signingInput)
      ),
    catch: failed("sign"),
  });

  return `${signingInput}.${Base64Url.encode(new Uint8Array(signature))}`;
});

export const DEVICE_TOKEN_PATTERN = /^d\.(?<deviceId>[^.]+)\.[^.]+$/u;

export const deviceIdOfToken = (token: string): Option.Option<DeviceId> =>
  Option.flatMap(
    Option.fromNullishOr(DEVICE_TOKEN_PATTERN.exec(token)?.groups?.deviceId),
    Schema.decodeUnknownOption(DeviceId)
  );
