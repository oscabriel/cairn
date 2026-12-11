import path from "node:path";

import { AccountId, ApprovalId, ThreadId } from "@cairn/domain/Ids";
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
import { Aead, SecureRandom } from "effect/crypto";

import {
  CredentialVault,
  MASTER_KEY_BYTES,
  VAULT_ALGORITHM,
  VAULT_FILE,
  VAULT_FORMAT,
  VAULT_VERSION,
} from "../src/vault/CredentialVault.ts";
import type {
  RequestedSecret,
  VaultFileOptions,
} from "../src/vault/CredentialVault.ts";

const VALUE = "ghp_requestedSecretValue0123456789";

const MASTER_KEY = Uint8Array.from(
  { length: MASTER_KEY_BYTES },
  (_, index) => (index * 7) % 256
);

const THREAD = ThreadId.make("t-secret");

const FIRST = ApprovalId.make("tool.t11");

const SECOND = ApprovalId.make("tool.t12");

const openVault = (options: VaultFileOptions) =>
  Layer.build(CredentialVault.layerFile(options)).pipe(
    Effect.map((context) => Context.get(context, CredentialVault))
  );

const tempDir = Effect.flatMap(FileSystem.FileSystem, (fs) =>
  fs.makeTempDirectoryScoped({ prefix: "cairn-requested-secrets-" })
);

const givenAt = (millis: number): DateTime.Utc => DateTime.makeUnsafe(millis);

const secretOf = (value: string, millis: number): RequestedSecret => ({
  threadId: THREAD,
  value: Redacted.make(value),
  givenAt: givenAt(millis),
});

const valueOf = (secret: Option.Option<RequestedSecret>): string =>
  Option.match(secret, {
    onNone: () => "none",
    onSome: (found) => Redacted.value(found.value),
  });

const Envelope = Schema.fromJsonString(
  Schema.Struct({
    format: Schema.String,
    version: Schema.Finite,
    algorithm: Schema.String,
    keyId: Schema.String,
    nonce: Schema.Uint8ArrayFromBase64,
    ciphertext: Schema.Uint8ArrayFromBase64,
  })
);

const decodeEnvelope = Schema.decodeEffect(Envelope);

const encodeEnvelope = Schema.encodeEffect(Envelope);

const OlderContents = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
);

const decodeOlder = Schema.decodeEffect(OlderContents);

const encodeOlder = Schema.encodeEffect(OlderContents);

const rewriteWithoutRequestedSecrets = Effect.fnUntraced(function* (
  file: string
) {
  const fs = yield* FileSystem.FileSystem;
  const aead = yield* Aead.Aead;
  const envelope = yield* decodeEnvelope(yield* fs.readFileString(file));
  const key = yield* Aead.key(Aead.aes256Gcm, MASTER_KEY);
  const aad = new TextEncoder().encode(
    `${VAULT_FORMAT}:${VAULT_VERSION}:${VAULT_ALGORITHM}:${envelope.keyId}`
  );
  const plaintext = yield* aead.decrypt(key, envelope.ciphertext, {
    nonce: envelope.nonce,
    aad,
  });
  const contents = yield* decodeOlder(new TextDecoder().decode(plaintext));
  const { requestedSecrets: _dropped, ...older } = contents;
  const ciphertext = yield* aead.encrypt(
    key,
    new TextEncoder().encode(yield* encodeOlder(older)),
    { nonce: envelope.nonce, aad }
  );

  yield* fs.writeFileString(
    file,
    yield* encodeEnvelope({ ...envelope, ciphertext })
  );

  return Object.keys(contents).includes("requestedSecrets");
});

const crypto = Layer.mergeAll(
  NodeServices.layer,
  Aead.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
);

describe("a requested secret in the credential vault", () => {
  it.effect(
    "is kept encrypted until it is read and removed, and survives a restart",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dataDir = yield* tempDir;
        const masterKey = Redacted.make(MASTER_KEY);
        const vault = yield* openVault({ dataDir, masterKey });

        yield* vault.putRequestedSecret(FIRST, secretOf(VALUE, 1000));

        const raw = yield* fs.readFileString(path.join(dataDir, VAULT_FILE));
        const reopened = yield* openVault({ dataDir, masterKey });
        const kept = valueOf(yield* reopened.requestedSecret(FIRST));

        yield* reopened.removeRequestedSecret(FIRST);

        assert.notInclude(raw, VALUE);
        assert.strictEqual(kept, VALUE);
        assert.strictEqual(
          valueOf(
            yield* (yield* openVault({ dataDir, masterKey })).requestedSecret(
              FIRST
            )
          ),
          "none"
        );
      }).pipe(Effect.scoped, Effect.provide(crypto))
  );

  it.effect(
    "lists the requests it holds a secret for, and drops one on removal",
    () =>
      Effect.gen(function* () {
        const dataDir = yield* tempDir;
        const vault = yield* openVault({
          dataDir,
          masterKey: Redacted.make(MASTER_KEY),
        });

        yield* vault.putRequestedSecret(FIRST, secretOf("first value", 1000));
        yield* vault.putRequestedSecret(SECOND, secretOf("second value", 5000));

        const both = (yield* vault.requestedSecretIds).toSorted();

        yield* vault.removeRequestedSecret(FIRST);

        assert.deepStrictEqual(both, [FIRST, SECOND]);
        assert.deepStrictEqual(yield* vault.requestedSecretIds, [SECOND]);
        assert.strictEqual(
          valueOf(yield* vault.requestedSecret(FIRST)),
          "none"
        );
      }).pipe(Effect.scoped, Effect.provide(crypto))
  );

  it.effect(
    "opens a vault written before requested secrets existed, keeping what it held",
    () =>
      Effect.gen(function* () {
        const dataDir = yield* tempDir;
        const masterKey = Redacted.make(MASTER_KEY);
        const vault = yield* openVault({ dataDir, masterKey });
        const account = AccountId.make("acct_kept");

        yield* vault.setProvider(account, {
          _tag: "ApiKey",
          key: Redacted.make("sk-kept-provider-key"),
        });

        const hadField = yield* rewriteWithoutRequestedSecrets(
          path.join(dataDir, VAULT_FILE)
        );
        const older = yield* openVault({ dataDir, masterKey });

        yield* older.putRequestedSecret(FIRST, secretOf(VALUE, 1000));

        assert.isTrue(hadField);
        assert.isTrue(Option.isSome(yield* older.provider(account)));
        assert.strictEqual(valueOf(yield* older.requestedSecret(FIRST)), VALUE);
      }).pipe(Effect.scoped, Effect.provide(crypto))
  );
});
