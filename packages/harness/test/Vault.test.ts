import path from "node:path";

import { AccountId, BrainId, DeviceId } from "@cairn/domain/Ids";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";

import {
  CredentialVault,
  keyPrefixOf,
  MASTER_KEY_BYTES,
  SECRET_FILE_MODE,
  VAULT_FILE,
  VAULT_KEY_FILE,
  VaultError,
} from "../src/vault/CredentialVault.ts";
import type {
  ProviderSecret,
  VaultFileOptions,
} from "../src/vault/CredentialVault.ts";

const SECRET_KEY = "sk-test-0123456789abcdefghijklmnopqrstuvwxyz";

const openVault = (options: VaultFileOptions) =>
  Layer.build(CredentialVault.layerFile(options)).pipe(
    Effect.map((context) => Context.get(context, CredentialVault))
  );

const openVaultError = (options: VaultFileOptions) =>
  openVault(options).pipe(
    Effect.flip,
    Effect.map((error) => {
      assert.instanceOf(error, VaultError);

      return error;
    })
  );

const tempDir = Effect.flatMap(FileSystem.FileSystem, (fs) =>
  fs.makeTempDirectoryScoped({ prefix: "cairn-vault-" })
);

const apiKey = (key: string): ProviderSecret => ({
  _tag: "ApiKey",
  key: Redacted.make(key),
});

const keyOf = (secret: Option.Option<ProviderSecret>): string =>
  Option.match(secret, {
    onNone: () => "none",
    onSome: (found) =>
      found._tag === "ApiKey"
        ? Redacted.value(found.key)
        : Redacted.value(found.accessToken),
  });

const Envelope = Schema.fromJsonString(
  Schema.Struct({
    format: Schema.String,
    version: Schema.Finite,
    algorithm: Schema.String,
    keyId: Schema.String,
    nonce: Schema.String,
    ciphertext: Schema.Uint8ArrayFromBase64,
  })
);

const decodeEnvelope = Schema.decodeEffect(Envelope);

const encodeEnvelope = Schema.encodeEffect(Envelope);

describe("CredentialVault.layerFile", () => {
  it.effect("round-trips every kind of secret through an encrypted file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDir = yield* tempDir;
      const vault = yield* openVault({ dataDir });
      const expiresAt = DateTime.makeUnsafe(1_900_000_000_000);

      yield* vault.setProvider(AccountId.make("acct_api"), apiKey(SECRET_KEY));
      yield* vault.setProvider(AccountId.make("acct_oauth"), {
        _tag: "OAuth",
        accessToken: Redacted.make("access-token-value-1"),
        refreshToken: Redacted.make("refresh-token-value-1"),
        expiresAt,
      });
      yield* vault.setDevice(DeviceId.make("dev_phone"), {
        tokenDigest: Redacted.make("digest-of-device-token"),
        keyThumbprint: Option.some("device-key-thumbprint"),
        push: Option.some({
          endpoint: Redacted.make("https://push.example/abc"),
          auth: Redacted.make("push-auth-secret"),
          p256dh: "BPublicKey",
        }),
      });
      yield* vault.setPeer(BrainId.make("brain_b"), {
        bearerToken: Redacted.make("peer-bearer-token"),
      });
      yield* vault.setExecutorGrant({
        accessToken: Redacted.make("executor-access"),
        refreshToken: Option.some(Redacted.make("executor-refresh")),
        expiresAt: Option.some(expiresAt),
        clientId: "cairn-brain",
        baseUrl: "https://executor.example",
        connection: Option.none(),
      });
      yield* vault.setVapidKeys({
        publicKey: "BVapidPublic",
        privateKey: Redacted.make("vapid-private"),
        subject: "mailto:brain@example.invalid",
      });

      const raw = yield* fs.readFileString(path.join(dataDir, VAULT_FILE));

      for (const secret of [
        SECRET_KEY,
        "access-token-value-1",
        "digest-of-device-token",
        "peer-bearer-token",
        "executor-access",
        "vapid-private",
      ]) {
        assert.notInclude(raw, secret);
      }

      const reopened = yield* openVault({ dataDir });

      assert.strictEqual(
        keyOf(yield* reopened.provider(AccountId.make("acct_api"))),
        SECRET_KEY
      );

      const oauth = yield* reopened.provider(AccountId.make("acct_oauth"));

      assert.strictEqual(keyOf(oauth), "access-token-value-1");
      assert.isTrue(
        Option.isSome(oauth) &&
          oauth.value._tag === "OAuth" &&
          DateTime.toEpochMillis(oauth.value.expiresAt) === 1_900_000_000_000
      );

      const device = yield* reopened.device(DeviceId.make("dev_phone"));

      assert.isTrue(Option.isSome(device));

      if (Option.isSome(device) && Option.isSome(device.value.push)) {
        assert.strictEqual(
          Redacted.value(device.value.push.value.endpoint),
          "https://push.example/abc"
        );
        assert.strictEqual(device.value.push.value.p256dh, "BPublicKey");
        assert.deepStrictEqual(
          device.value.keyThumbprint,
          Option.some("device-key-thumbprint")
        );
      } else {
        assert.fail("the device push subscription was not reloaded");
      }

      const peer = yield* reopened.peer(BrainId.make("brain_b"));

      assert.strictEqual(
        Option.map(peer, (found) => Redacted.value(found.bearerToken)).pipe(
          Option.getOrElse(() => "none")
        ),
        "peer-bearer-token"
      );

      const grant = yield* reopened.executorGrant;

      assert.strictEqual(
        Option.map(grant, (found) => found.clientId).pipe(
          Option.getOrElse(() => "none")
        ),
        "cairn-brain"
      );

      const vapid = yield* reopened.vapidKeys;

      assert.strictEqual(
        Option.map(vapid, (found) => Redacted.value(found.privateKey)).pipe(
          Option.getOrElse(() => "none")
        ),
        "vapid-private"
      );

      yield* reopened.removeProvider(AccountId.make("acct_api"));
      yield* reopened.clearExecutorGrant;

      const third = yield* openVault({ dataDir });

      assert.isTrue(
        Option.isNone(yield* third.provider(AccountId.make("acct_api")))
      );
      assert.isTrue(Option.isNone(yield* third.executorGrant));
      assert.deepStrictEqual(yield* third.providerAccounts, [
        AccountId.make("acct_oauth"),
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect(
    "writes the key and the vault with mode 0600 and leaves no temp file",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dataDir = yield* tempDir;
        const vault = yield* openVault({ dataDir });

        yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));

        const keyInfo = yield* fs.stat(path.join(dataDir, VAULT_KEY_FILE));
        const vaultInfo = yield* fs.stat(path.join(dataDir, VAULT_FILE));

        assert.strictEqual(keyInfo.mode % 0o1000, SECRET_FILE_MODE);
        assert.strictEqual(vaultInfo.mode % 0o1000, SECRET_FILE_MODE);
        assert.strictEqual(Number(keyInfo.size), MASTER_KEY_BYTES);

        const entries = yield* fs.readDirectory(dataDir);

        assert.deepStrictEqual(entries.toSorted(), [
          VAULT_FILE,
          VAULT_KEY_FILE,
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect("uses a fresh nonce for every save", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDir = yield* tempDir;
      const vault = yield* openVault({ dataDir });
      const file = path.join(dataDir, VAULT_FILE);

      yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));
      const first = yield* decodeEnvelope(yield* fs.readFileString(file));

      yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));
      const second = yield* decodeEnvelope(yield* fs.readFileString(file));

      assert.notStrictEqual(first.nonce, second.nonce);
      assert.strictEqual(first.keyId, second.keyId);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect("refuses a tampered ciphertext and leaves the file in place", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDir = yield* tempDir;
      const vault = yield* openVault({ dataDir });
      const file = path.join(dataDir, VAULT_FILE);

      yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));

      const envelope = yield* decodeEnvelope(yield* fs.readFileString(file));
      const flipped = Uint8Array.from(envelope.ciphertext);

      flipped[0] = 255 - (flipped[0] ?? 0);

      const tampered = yield* encodeEnvelope({
        ...envelope,
        ciphertext: flipped,
      });

      yield* fs.writeFileString(file, tampered);

      const error = yield* openVaultError({ dataDir });

      assert.strictEqual(error.reason, "tampered");
      assert.strictEqual(error.operation, "load");
      assert.notInclude(error.message, SECRET_KEY);
      assert.strictEqual(yield* fs.readFileString(file), tampered);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect("refuses an envelope whose header was edited", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDir = yield* tempDir;
      const vault = yield* openVault({ dataDir });
      const file = path.join(dataDir, VAULT_FILE);

      yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));

      const envelope = yield* decodeEnvelope(yield* fs.readFileString(file));

      yield* fs.writeFileString(
        file,
        yield* encodeEnvelope({ ...envelope, version: 2 })
      );

      const error = yield* openVaultError({ dataDir });

      assert.strictEqual(error.reason, "malformed");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect("refuses a wrong master key without resetting the vault", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDir = yield* tempDir;
      const vault = yield* openVault({ dataDir });
      const file = path.join(dataDir, VAULT_FILE);

      yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));

      const before = yield* fs.readFileString(file);

      const error = yield* openVaultError({
        dataDir,
        masterKey: Redacted.make(new Uint8Array(MASTER_KEY_BYTES).fill(7)),
      });

      assert.strictEqual(error.reason, "wrong_key");
      assert.strictEqual(yield* fs.readFileString(file), before);

      const again = yield* openVault({ dataDir });

      assert.strictEqual(
        keyOf(yield* again.provider(AccountId.make("acct_1"))),
        SECRET_KEY
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect(
    "accepts an explicit master key and refuses one of the wrong size",
    () =>
      Effect.gen(function* () {
        const dataDir = yield* tempDir;
        const masterKey = Redacted.make(
          new Uint8Array(MASTER_KEY_BYTES).fill(42)
        );
        const vault = yield* openVault({ dataDir, masterKey });

        yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));

        const reopened = yield* openVault({ dataDir, masterKey });

        assert.strictEqual(
          keyOf(yield* reopened.provider(AccountId.make("acct_1"))),
          SECRET_KEY
        );

        const error = yield* openVaultError({
          dataDir,
          masterKey: Redacted.make(new Uint8Array(16)),
        });

        assert.strictEqual(error.reason, "invalid_key");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect("refuses to mint a fresh key beside an existing vault file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDir = yield* tempDir;
      const vault = yield* openVault({ dataDir });
      const file = path.join(dataDir, VAULT_FILE);

      yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));

      const before = yield* fs.readFileString(file);

      yield* fs.remove(path.join(dataDir, VAULT_KEY_FILE));

      const error = yield* openVaultError({ dataDir });

      assert.strictEqual(error.reason, "wrong_key");
      assert.strictEqual(error.operation, "open_key");
      assert.isFalse(yield* fs.exists(path.join(dataDir, VAULT_KEY_FILE)));
      assert.strictEqual(yield* fs.readFileString(file), before);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect("leaves no temporary file behind after saves", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDir = yield* tempDir;
      const vault = yield* openVault({ dataDir });

      yield* vault.setProvider(AccountId.make("acct_1"), apiKey(SECRET_KEY));
      yield* vault.removeProvider(AccountId.make("acct_1"));

      assert.deepStrictEqual((yield* fs.readDirectory(dataDir)).toSorted(), [
        VAULT_FILE,
        VAULT_KEY_FILE,
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect("refuses a vault file that is not an envelope", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDir = yield* tempDir;

      yield* openVault({ dataDir });
      yield* fs.writeFileString(path.join(dataDir, VAULT_FILE), "not json");

      const error = yield* openVaultError({ dataDir });

      assert.strictEqual(error.reason, "malformed");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.effect("serializes concurrent writes so none is lost", () =>
    Effect.gen(function* () {
      const dataDir = yield* tempDir;
      const vault = yield* openVault({ dataDir });
      const ids = Array.from({ length: 40 }, (_, index) =>
        AccountId.make(`acct_${index}`)
      );

      yield* Effect.forEach(
        ids,
        (id) => vault.setProvider(id, apiKey(`sk-${id}`)),
        { concurrency: "unbounded", discard: true }
      );

      yield* Effect.forEach(
        Array.from({ length: 20 }),
        () =>
          vault.updateProvider(AccountId.make("counter"), (current) =>
            Effect.succeedSome(apiKey(String(Number(keyOf(current)) + 1 || 1)))
          ),
        { concurrency: "unbounded", discard: true }
      );

      const reopened = yield* openVault({ dataDir });

      assert.strictEqual((yield* reopened.providerAccounts).length, 41);

      for (const id of ids) {
        assert.strictEqual(keyOf(yield* reopened.provider(id)), `sk-${id}`);
      }

      assert.strictEqual(
        keyOf(yield* reopened.provider(AccountId.make("counter"))),
        "20"
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );
});

describe("CredentialVault.layerMemory", () => {
  it.effect("keeps secrets in memory and removes them on request", () =>
    Effect.gen(function* () {
      const vault = yield* CredentialVault;
      const id = AccountId.make("acct_mem");

      assert.isTrue(Option.isNone(yield* vault.provider(id)));

      yield* vault.setProvider(id, apiKey(SECRET_KEY));
      assert.strictEqual(keyOf(yield* vault.provider(id)), SECRET_KEY);

      const updated = yield* vault.updateProvider(id, () => Effect.succeedNone);

      assert.isTrue(Option.isNone(updated));
      assert.isTrue(Option.isNone(yield* vault.provider(id)));
    }).pipe(Effect.provide(CredentialVault.layerMemory))
  );

  it.effect("keeps the stored secret when a modify returns none", () =>
    Effect.gen(function* () {
      const vault = yield* CredentialVault;
      const id = AccountId.make("acct_mem");

      yield* vault.setProvider(id, apiKey(SECRET_KEY));

      const kept = yield* vault.modifyProvider(id, () => Effect.succeedNone);

      assert.strictEqual(keyOf(kept), SECRET_KEY);
      assert.strictEqual(keyOf(yield* vault.provider(id)), SECRET_KEY);

      const replaced = yield* vault.modifyProvider(id, () =>
        Effect.succeedSome(apiKey("sk-replaced"))
      );

      assert.strictEqual(keyOf(replaced), "sk-replaced");
      assert.strictEqual(keyOf(yield* vault.provider(id)), "sk-replaced");
    }).pipe(Effect.provide(CredentialVault.layerMemory))
  );

  it.effect("leaves the vault unchanged when an update fails", () =>
    Effect.gen(function* () {
      const vault = yield* CredentialVault;
      const id = AccountId.make("acct_mem");

      yield* vault.setProvider(id, apiKey(SECRET_KEY));

      const failed = yield* vault
        .updateProvider(id, () => Effect.fail("refresh refused" as const))
        .pipe(Effect.flip);

      assert.strictEqual(failed, "refresh refused");
      assert.strictEqual(keyOf(yield* vault.provider(id)), SECRET_KEY);
    }).pipe(Effect.provide(CredentialVault.layerMemory))
  );

  it.effect(
    "changes a stored device in place, keeping its key binding, and leaves an unknown device absent",
    () =>
      Effect.gen(function* () {
        const vault = yield* CredentialVault;
        const id = DeviceId.make("dev_bound");

        yield* vault.setDevice(id, {
          tokenDigest: Redacted.make("digest"),
          keyThumbprint: Option.some("thumbprint"),
          push: Option.none(),
        });

        const changed = yield* vault.modifyDevice(id, (device) => ({
          ...device,
          push: Option.some({
            endpoint: Redacted.make("https://push.example/xyz"),
            auth: Redacted.make("auth"),
            p256dh: "BKey",
          }),
        }));
        const unknown = yield* vault.modifyDevice(
          DeviceId.make("dev_unknown"),
          (device) => device
        );
        const stored = yield* vault.device(id);

        assert.deepStrictEqual(
          Option.map(changed, (device) => [
            device.keyThumbprint,
            Option.isSome(device.push),
          ]),
          Option.some([Option.some("thumbprint"), true])
        );
        assert.deepStrictEqual(
          Option.flatMap(stored, (device) => device.keyThumbprint),
          Option.some("thumbprint")
        );
        assert.isTrue(Option.isNone(unknown));
        assert.isTrue(
          Option.isNone(yield* vault.device(DeviceId.make("dev_unknown")))
        );
      }).pipe(Effect.provide(CredentialVault.layerMemory))
  );
});

describe("key prefixes", () => {
  it("shows at most eight safe characters of a long key", () => {
    assert.deepStrictEqual(
      keyPrefixOf("sk-ant-api03-abcdefghijklmnop"),
      Option.some("sk-ant-a")
    );
    assert.deepStrictEqual(
      keyPrefixOf(Redacted.make("sk-or-v1-0123456789")),
      Option.some("sk-or-v1")
    );
  });

  it("never shows a whole short secret", () => {
    assert.deepStrictEqual(keyPrefixOf("abcdefghijkl"), Option.some("abcd"));
    assert.deepStrictEqual(
      keyPrefixOf("abcdefghijklmnop"),
      Option.some("abcd")
    );
    assert.deepStrictEqual(
      keyPrefixOf("abcdefghijklmnopq"),
      Option.some("abcdefgh")
    );
    assert.deepStrictEqual(keyPrefixOf("abcdef"), Option.some("ab"));
    assert.deepStrictEqual(keyPrefixOf("abc"), Option.some("a"));
    assert.deepStrictEqual(keyPrefixOf("ab"), Option.none());
    assert.deepStrictEqual(keyPrefixOf(""), Option.none());
  });

  it("stops at the first character a KeyPrefix may not hold", () => {
    assert.deepStrictEqual(
      keyPrefixOf("ab$cdefghijklmnopqrst"),
      Option.some("ab")
    );
    assert.deepStrictEqual(keyPrefixOf("$secret-value-long"), Option.none());
  });
});
