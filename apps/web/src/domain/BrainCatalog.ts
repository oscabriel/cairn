import { BrainId, DeviceId } from "@cairn/domain/Ids";
import { HttpUrl } from "@cairn/domain/Types";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import { KeyValueStore } from "effect/persistence";

import { ClientStorage } from "./ClientStorage.ts";

export const BRAINS_KEY = "cairn:brains:v1";

export const BRAIN_TOKENS_KEY = "cairn:brain-tokens:v1";

export const BrainUrl = HttpUrl.pipe(Schema.brand("BrainUrl"));

export type BrainUrl = typeof BrainUrl.Type;

export const BrainEntry = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  url: BrainUrl,
  deviceId: Schema.OptionFromNullOr(DeviceId),
  authMode: Schema.String,
  sameOrigin: Schema.Boolean,
  addedAt: Schema.DateTimeUtcFromMillis,
});

export type BrainEntry = typeof BrainEntry.Type;

export type BrainDraft = Omit<BrainEntry, "addedAt">;

export const Catalog = Schema.Struct({
  brains: Schema.Array(BrainEntry),
  active: Schema.OptionFromNullOr(BrainId),
});

export type Catalog = typeof Catalog.Type;

export const EMPTY_CATALOG: Catalog = { brains: [], active: Option.none() };

export const StoredTokens = Schema.Record(BrainId, Schema.String);

export type DeviceTokens = ReadonlyMap<BrainId, Redacted.Redacted>;

export const NO_TOKENS: DeviceTokens = new Map();

export const PairingUriRefusal = Schema.Literals([
  "not_a_pairing_link",
  "bad_brain_url",
  "missing_code",
  "bad_code",
  "bad_brain_id",
]);

export type PairingUriRefusal = typeof PairingUriRefusal.Type;

export class PairingUriRefused extends Schema.TaggedError<PairingUriRefused>()(
  "PairingUriRefused",
  { reason: PairingUriRefusal }
) {}

export const PairingLink = Schema.Struct({
  url: BrainUrl,
  code: Schema.String,
  brainId: Schema.Option(BrainId),
  name: Schema.Option(Schema.String),
});

export type PairingLink = typeof PairingLink.Type;

export const CatalogWriteReason = Schema.Literals(["storage", "encoding"]);

export class CatalogWriteFailed extends Schema.TaggedError<CatalogWriteFailed>()(
  "CatalogWriteFailed",
  { key: Schema.String, reason: CatalogWriteReason }
) {}

const PAIRING_CODE_PATTERN = /^[A-Za-z0-9-]{1,32}$/u;

const decodeBrainUrl = Schema.decodeUnknownOption(BrainUrl);

const decodeBrainId = Schema.decodeUnknownOption(BrainId);

const parseUrl = Option.liftThrowable((raw: string) => new URL(raw));

export const brainUrlOf = (raw: string): Option.Option<BrainUrl> =>
  Option.flatMap(parseUrl(raw.trim()), (url) =>
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === ""
      ? decodeBrainUrl(`${url.origin}${url.pathname.replace(/\/+$/u, "")}`)
      : Option.none()
  );

const NAMES_A_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//iu;

const IPV4_HOST = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

export const isLoopbackHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "127.0.0.1" ||
  hostname === "[::1]";

const isLocalNetworkHost = (hostname: string): boolean =>
  isLoopbackHost(hostname) ||
  hostname.endsWith(".local") ||
  IPV4_HOST.test(hostname);

const overHttps = (url: URL): string => {
  const secured = new URL(url.href);

  secured.protocol = "https:";

  return secured.href;
};

export const typedBrainUrlOf = (
  raw: string,
  page: { readonly secure: boolean }
): Option.Option<BrainUrl> => {
  const typed = raw.trim();
  const namesScheme = NAMES_A_SCHEME.test(typed);

  return Option.flatMap(
    parseUrl(namesScheme ? typed : `http://${typed}`),
    (url) => {
      const publicHost = !namesScheme && !isLocalNetworkHost(url.hostname);
      const blockedByPage = page.secure && !isLoopbackHost(url.hostname);

      return brainUrlOf(
        url.protocol === "http:" && (publicHost || blockedByPage)
          ? overHttps(url)
          : url.href
      );
    }
  );
};

export const list = (catalog: Catalog): ReadonlyArray<BrainEntry> =>
  catalog.brains;

export const find = (
  catalog: Catalog,
  brainId: BrainId
): Option.Option<BrainEntry> =>
  Option.fromUndefinedOr(
    catalog.brains.find((entry) => entry.brainId === brainId)
  );

export const activeBrainId = (catalog: Catalog): Option.Option<BrainId> =>
  Option.orElse(
    Option.filter(catalog.active, (brainId) =>
      Option.isSome(find(catalog, brainId))
    ),
    () =>
      Option.map(
        Option.fromUndefinedOr(catalog.brains[0]),
        (entry) => entry.brainId
      )
  );

export const addOrUpdate = (catalog: Catalog, entry: BrainEntry): Catalog => {
  const known = find(catalog, entry.brainId);
  const kept = Option.match(known, {
    onNone: () => entry,
    onSome: (previous) => ({ ...entry, addedAt: previous.addedAt }),
  });

  return {
    brains: Option.isSome(known)
      ? catalog.brains.map((current) =>
          current.brainId === entry.brainId ? kept : current
        )
      : [...catalog.brains, kept],
    active: Option.orElse(activeBrainId(catalog), () =>
      Option.some(entry.brainId)
    ),
  };
};

const activeBrainIdOf = (catalog: Catalog): Catalog => ({
  brains: catalog.brains,
  active: activeBrainId(catalog),
});

export const remove = (catalog: Catalog, brainId: BrainId): Catalog => {
  const brains = catalog.brains.filter((entry) => entry.brainId !== brainId);

  return activeBrainIdOf({ brains, active: catalog.active });
};

export const select = (catalog: Catalog, brainId: BrainId): Catalog =>
  Option.isSome(find(catalog, brainId))
    ? { brains: catalog.brains, active: Option.some(brainId) }
    : catalog;

export const tokenOf = (
  tokens: DeviceTokens,
  brainId: BrainId
): Option.Option<Redacted.Redacted> =>
  Option.fromUndefinedOr(tokens.get(brainId));

export const setToken = (
  tokens: DeviceTokens,
  brainId: BrainId,
  token: Redacted.Redacted
): DeviceTokens => new Map([...tokens, [brainId, token]]);

export const clearToken = (
  tokens: DeviceTokens,
  brainId: BrainId
): DeviceTokens =>
  tokens.has(brainId)
    ? new Map([...tokens].filter(([known]) => known !== brainId))
    : tokens;

const refuse = (reason: PairingUriRefusal) =>
  Result.fail(new PairingUriRefused({ reason }));

const isPairingPath = (url: URL): boolean =>
  url.hostname === "pair" ||
  url.pathname === "pair" ||
  url.pathname === "//pair";

export const parsePairingUri = (
  raw: string
): Result.Result<PairingLink, PairingUriRefused> => {
  const parsed = parseUrl(raw.trim());

  if (
    Option.isNone(parsed) ||
    parsed.value.protocol !== "cairn:" ||
    !isPairingPath(parsed.value)
  ) {
    return refuse("not_a_pairing_link");
  }

  const params = parsed.value.searchParams;
  const url = Option.flatMap(
    Option.fromNullishOr(params.get("url")),
    brainUrlOf
  );

  if (Option.isNone(url)) {
    return refuse("bad_brain_url");
  }

  const code = Option.map(Option.fromNullishOr(params.get("code")), (value) =>
    value.trim()
  );

  if (Option.isNone(code) || code.value === "") {
    return refuse("missing_code");
  }

  if (!PAIRING_CODE_PATTERN.test(code.value)) {
    return refuse("bad_code");
  }

  const rawBrainId = Option.fromNullishOr(params.get("brainId"));
  const brainId = Option.flatMap(rawBrainId, decodeBrainId);

  if (Option.isSome(rawBrainId) && Option.isNone(brainId)) {
    return refuse("bad_brain_id");
  }

  const name = Option.filter(
    Option.map(Option.fromNullishOr(params.get("name")), (value) =>
      value.trim()
    ),
    (value) => value !== ""
  );

  return Result.succeed({ url: url.value, code: code.value, brainId, name });
};

const tokensOfStored = (stored: typeof StoredTokens.Type): DeviceTokens =>
  new Map(
    Object.entries(stored).flatMap(([brainId, token]) =>
      Option.match(decodeBrainId(brainId), {
        onNone: () => [],
        onSome: (id) => [[id, Redacted.make(token)] as const],
      })
    )
  );

const storedOfTokens = (tokens: DeviceTokens): typeof StoredTokens.Type =>
  Object.fromEntries(
    [...tokens].map(([brainId, token]) => [brainId, Redacted.value(token)])
  );

export class BrainCatalog extends Context.Service<
  BrainCatalog,
  {
    readonly catalog: Effect.Effect<Catalog>;
    readonly list: Effect.Effect<ReadonlyArray<BrainEntry>>;
    readonly activeBrainId: Effect.Effect<Option.Option<BrainId>>;
    find(brainId: BrainId): Effect.Effect<Option.Option<BrainEntry>>;
    addOrUpdate(
      draft: BrainDraft
    ): Effect.Effect<BrainEntry, CatalogWriteFailed>;
    remove(brainId: BrainId): Effect.Effect<void, CatalogWriteFailed>;
    select(brainId: BrainId): Effect.Effect<Catalog, CatalogWriteFailed>;
    tokenOf(brainId: BrainId): Effect.Effect<Option.Option<Redacted.Redacted>>;
    setToken(
      brainId: BrainId,
      token: Redacted.Redacted
    ): Effect.Effect<void, CatalogWriteFailed>;
    clearToken(brainId: BrainId): Effect.Effect<void, CatalogWriteFailed>;
  }
>()("cairn/web/domain/BrainCatalog") {
  static readonly layerNoDeps = Layer.effect(
    BrainCatalog,
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const catalogs = KeyValueStore.toSchemaStore(store, Catalog);
      const tokenStore = KeyValueStore.toSchemaStore(store, StoredTokens);

      const readCatalog = catalogs.get(BRAINS_KEY).pipe(
        Effect.map(Option.getOrElse(() => EMPTY_CATALOG)),
        Effect.catchTags({
          KeyValueStoreError: () => Effect.succeed(EMPTY_CATALOG),
          SchemaError: () =>
            Effect.logWarning(
              "BrainCatalog: the saved brains did not decode; starting from an empty catalog"
            ).pipe(Effect.as(EMPTY_CATALOG)),
        })
      );

      const readTokens = tokenStore.get(BRAIN_TOKENS_KEY).pipe(
        Effect.map(
          Option.match({ onNone: () => NO_TOKENS, onSome: tokensOfStored })
        ),
        Effect.catchTags({
          KeyValueStoreError: () => Effect.succeed(NO_TOKENS),
          SchemaError: () =>
            Effect.logWarning(
              "BrainCatalog: the saved device tokens did not decode; pair those brains again"
            ).pipe(Effect.as(NO_TOKENS)),
        })
      );

      const writeCatalog = (next: Catalog) =>
        catalogs.set(BRAINS_KEY, next).pipe(
          Effect.catchTags({
            KeyValueStoreError: () =>
              Effect.fail(
                new CatalogWriteFailed({ key: BRAINS_KEY, reason: "storage" })
              ),
            SchemaError: () =>
              Effect.fail(
                new CatalogWriteFailed({ key: BRAINS_KEY, reason: "encoding" })
              ),
          })
        );

      const writeTokens = (next: DeviceTokens) =>
        tokenStore.set(BRAIN_TOKENS_KEY, storedOfTokens(next)).pipe(
          Effect.catchTags({
            KeyValueStoreError: () =>
              Effect.fail(
                new CatalogWriteFailed({
                  key: BRAIN_TOKENS_KEY,
                  reason: "storage",
                })
              ),
            SchemaError: () =>
              Effect.fail(
                new CatalogWriteFailed({
                  key: BRAIN_TOKENS_KEY,
                  reason: "encoding",
                })
              ),
          })
        );

      const addOrUpdateBrain = Effect.fn("BrainCatalog.addOrUpdate")(function* (
        draft: BrainDraft
      ) {
        const addedAt = yield* DateTime.now;
        const current = yield* readCatalog;
        const next = addOrUpdate(current, { ...draft, addedAt });

        yield* writeCatalog(next);

        return Option.getOrElse(find(next, draft.brainId), () => ({
          ...draft,
          addedAt,
        }));
      });

      const removeBrain = Effect.fn("BrainCatalog.remove")(function* (
        brainId: BrainId
      ) {
        yield* writeCatalog(remove(yield* readCatalog, brainId));
        yield* writeTokens(clearToken(yield* readTokens, brainId));
      });

      const selectBrain = Effect.fn("BrainCatalog.select")(function* (
        brainId: BrainId
      ) {
        const next = select(yield* readCatalog, brainId);

        yield* writeCatalog(next);

        return next;
      });

      const setBrainToken = Effect.fn("BrainCatalog.setToken")(function* (
        brainId: BrainId,
        token: Redacted.Redacted
      ) {
        yield* writeTokens(setToken(yield* readTokens, brainId, token));
      });

      const clearBrainToken = Effect.fn("BrainCatalog.clearToken")(function* (
        brainId: BrainId
      ) {
        yield* writeTokens(clearToken(yield* readTokens, brainId));
      });

      return BrainCatalog.of({
        catalog: readCatalog,
        list: Effect.map(readCatalog, list),
        activeBrainId: Effect.map(readCatalog, activeBrainId),
        find: (brainId) =>
          Effect.map(readCatalog, (catalog) => find(catalog, brainId)),
        addOrUpdate: addOrUpdateBrain,
        remove: removeBrain,
        select: selectBrain,
        tokenOf: (brainId) =>
          Effect.map(readTokens, (tokens) => tokenOf(tokens, brainId)),
        setToken: setBrainToken,
        clearToken: clearBrainToken,
      });
    })
  );

  static readonly layer = BrainCatalog.layerNoDeps.pipe(
    Layer.provide(ClientStorage)
  );

  static readonly layerTest = BrainCatalog.layerNoDeps.pipe(
    Layer.provide(KeyValueStore.layerMemory)
  );
}

export const formatPairingUri = (link: {
  readonly url: string;
  readonly code: string;
  readonly brainId: Option.Option<BrainId>;
  readonly name: Option.Option<string>;
}): string => {
  const params = new URLSearchParams({ url: link.url, code: link.code });

  if (Option.isSome(link.brainId)) {
    params.set("brainId", link.brainId.value);
  }

  if (Option.isSome(link.name)) {
    params.set("name", link.name.value);
  }

  return `cairn://pair?${params.toString()}`;
};
