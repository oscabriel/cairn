import { ApprovalId, BrainId, ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted, Result } from "effect";
import { KeyValueStore } from "effect/persistence";

import {
  activeBrainId,
  BRAIN_TOKENS_KEY,
  BrainCatalog,
  BRAINS_KEY,
  brainUrlOf,
  parsePairingUri,
  typedBrainUrlOf,
} from "../src/domain/BrainCatalog.ts";
import type { BrainDraft, BrainUrl } from "../src/domain/BrainCatalog.ts";
import {
  applyClientSettings,
  CLIENT_SETTINGS_KEY,
  ClientSettings,
  DEFAULT_SETTINGS,
} from "../src/domain/ClientSettings.ts";
import {
  brainOfRoute,
  formatRoute,
  parseRoute,
  Route,
} from "../src/domain/Route.ts";

const urlOf = (raw: string): BrainUrl => Option.getOrThrow(brainUrlOf(raw));

const ATTIC = BrainId.make("brain-attic");

const STUDIO = BrainId.make("brain-studio");

const draftOf = (brainId: BrainId, name: string, url: string): BrainDraft => ({
  brainId,
  name,
  url: urlOf(url),
  deviceId: Option.none(),
  authMode: "device",
  sameOrigin: false,
});

const attic = draftOf(ATTIC, "Attic", "https://attic.example.test");

const studio = draftOf(STUDIO, "Studio", "http://studio.example.test:3774/");

const tokenText = (token: Option.Option<Redacted.Redacted>) =>
  Option.map(token, Redacted.value);

describe(BrainCatalog, () => {
  it.effect("holds several brains, selects one and forgets a removed one", () =>
    Effect.gen(function* () {
      const catalog = yield* BrainCatalog;

      assert.deepStrictEqual(yield* catalog.list, []);
      assert.isTrue(Option.isNone(yield* catalog.activeBrainId));

      yield* catalog.addOrUpdate(attic);
      yield* catalog.addOrUpdate(studio);

      assert.deepStrictEqual(
        (yield* catalog.list).map((entry) => entry.brainId),
        [ATTIC, STUDIO]
      );
      assert.deepStrictEqual(yield* catalog.activeBrainId, Option.some(ATTIC));

      yield* catalog.select(STUDIO);
      assert.deepStrictEqual(yield* catalog.activeBrainId, Option.some(STUDIO));

      yield* catalog.select(BrainId.make("brain-unknown"));
      assert.deepStrictEqual(yield* catalog.activeBrainId, Option.some(STUDIO));

      yield* catalog.remove(STUDIO);
      assert.deepStrictEqual(
        (yield* catalog.list).map((entry) => entry.brainId),
        [ATTIC]
      );
      assert.deepStrictEqual(yield* catalog.activeBrainId, Option.some(ATTIC));
    }).pipe(Effect.provide(BrainCatalog.layerTest))
  );

  it.effect("updates a known brain in place and keeps when it was added", () =>
    Effect.gen(function* () {
      const catalog = yield* BrainCatalog;
      const first = yield* catalog.addOrUpdate(attic);
      const renamed = yield* catalog.addOrUpdate({ ...attic, name: "Loft" });
      const listed = yield* catalog.list;

      assert.strictEqual(listed.length, 1);
      assert.strictEqual(renamed.name, "Loft");
      assert.deepStrictEqual(renamed.addedAt, first.addedAt);
    }).pipe(Effect.provide(BrainCatalog.layerTest))
  );

  it.effect("keeps each brain's device token apart from every other", () =>
    Effect.gen(function* () {
      const catalog = yield* BrainCatalog;

      yield* catalog.addOrUpdate(attic);
      yield* catalog.addOrUpdate(studio);
      yield* catalog.setToken(ATTIC, Redacted.make("attic-token"));
      yield* catalog.setToken(STUDIO, Redacted.make("studio-token"));

      assert.deepStrictEqual(
        tokenText(yield* catalog.tokenOf(ATTIC)),
        Option.some("attic-token")
      );
      assert.deepStrictEqual(
        tokenText(yield* catalog.tokenOf(STUDIO)),
        Option.some("studio-token")
      );

      yield* catalog.remove(ATTIC);

      assert.isTrue(Option.isNone(yield* catalog.tokenOf(ATTIC)));
      assert.deepStrictEqual(
        tokenText(yield* catalog.tokenOf(STUDIO)),
        Option.some("studio-token")
      );

      yield* catalog.clearToken(STUDIO);
      assert.isTrue(Option.isNone(yield* catalog.tokenOf(STUDIO)));
    }).pipe(Effect.provide(BrainCatalog.layerTest))
  );

  it.effect("persists the catalog and tokens across a fresh catalog", () =>
    Effect.gen(function* () {
      const store = yield* Layer.build(KeyValueStore.layerMemory);
      const fresh = BrainCatalog.layerNoDeps.pipe(
        Layer.provide(Layer.succeedContext(store))
      );

      yield* Effect.gen(function* () {
        const catalog = yield* BrainCatalog;

        yield* catalog.addOrUpdate(attic);
        yield* catalog.addOrUpdate(studio);
        yield* catalog.select(STUDIO);
        yield* catalog.setToken(STUDIO, Redacted.make("studio-token"));
      }).pipe(Effect.provide(fresh));

      const reread = yield* Effect.gen(function* () {
        const catalog = yield* BrainCatalog;

        return {
          brains: (yield* catalog.list).map((entry) => entry.brainId),
          active: yield* catalog.activeBrainId,
          token: tokenText(yield* catalog.tokenOf(STUDIO)),
        };
      }).pipe(Effect.provide(fresh));

      assert.deepStrictEqual(reread, {
        brains: [ATTIC, STUDIO],
        active: Option.some(STUDIO),
        token: Option.some("studio-token"),
      });
    }).pipe(Effect.scoped)
  );

  it.effect(
    "stores brains and tokens under separate keys in local storage",
    () =>
      Effect.gen(function* () {
        globalThis.localStorage.clear();

        const catalog = yield* BrainCatalog;

        yield* catalog.addOrUpdate(attic);
        yield* catalog.setToken(ATTIC, Redacted.make("attic-token"));

        const brains = globalThis.localStorage.getItem(BRAINS_KEY) ?? "";
        const tokens = globalThis.localStorage.getItem(BRAIN_TOKENS_KEY) ?? "";

        assert.include(brains, "brain-attic");
        assert.notInclude(brains, "attic-token");
        assert.include(tokens, "attic-token");

        globalThis.localStorage.clear();
      }).pipe(Effect.provide(BrainCatalog.layer))
  );

  it.effect("starts empty when the saved catalog does not decode", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      yield* store.set(BRAINS_KEY, "{not json");

      const catalog = yield* Effect.provide(
        BrainCatalog,
        BrainCatalog.layerNoDeps
      );

      assert.deepStrictEqual(yield* catalog.list, []);
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it("falls back to the first brain when the active one is gone", () => {
    assert.isTrue(
      Option.isNone(activeBrainId({ brains: [], active: Option.some(ATTIC) }))
    );
  });
});

describe(brainUrlOf, () => {
  it("trims a trailing slash and keeps a path", () => {
    assert.deepStrictEqual(
      brainUrlOf("https://brain.example.test/cairn/"),
      Option.some(urlOf("https://brain.example.test/cairn"))
    );
    assert.strictEqual(
      String(urlOf(" http://brain.example.test:3774/ ")),
      "http://brain.example.test:3774"
    );
  });

  it("refuses other schemes, credentials, queries and fragments", () => {
    for (const raw of [
      "ftp://brain.example.test",
      "https://someone:secret@brain.example.test",
      "https://brain.example.test/?ticket=1",
      "https://brain.example.test/#top",
      "not a url",
      "",
    ]) {
      assert.isTrue(Option.isNone(brainUrlOf(raw)), raw);
    }
  });
});

const typed = (raw: string, secure: boolean) =>
  Option.getOrUndefined(Option.map(typedBrainUrlOf(raw, { secure }), String));

describe(typedBrainUrlOf, () => {
  it("reaches a named host over https when no scheme is typed", () => {
    assert.strictEqual(
      typed("brain.example.test", false),
      "https://brain.example.test"
    );
    assert.strictEqual(
      typed(" brain.example.test/cairn/ ", true),
      "https://brain.example.test/cairn"
    );
  });

  it("keeps plain http for a brain on this machine or this network", () => {
    for (const [raw, url] of [
      ["localhost:3774", "http://localhost:3774"],
      ["127.0.0.1:3774", "http://127.0.0.1:3774"],
      ["attic.local:3774", "http://attic.local:3774"],
      ["192.168.1.20:3774", "http://192.168.1.20:3774"],
      ["http://brain.example.test:3774", "http://brain.example.test:3774"],
    ] as const) {
      assert.strictEqual(typed(raw, false), url, raw);
    }
  });

  it("turns http into https on a page that a browser bars from plain http", () => {
    assert.strictEqual(
      typed("http://brain.example.test", true),
      "https://brain.example.test"
    );
    assert.strictEqual(
      typed("attic.local:3774", true),
      "https://attic.local:3774"
    );
    assert.strictEqual(
      typed("http://localhost:3774", true),
      "http://localhost:3774"
    );
  });

  it("refuses what names no brain", () => {
    for (const raw of ["", "not a url", "ftp://brain.example.test"]) {
      assert.isTrue(Option.isNone(typedBrainUrlOf(raw, { secure: true })), raw);
    }
  });
});

describe(parsePairingUri, () => {
  it("reads a pairing link with its brain and name", () => {
    const parsed = parsePairingUri(
      "cairn://pair?url=https%3A%2F%2Fbrain.example.test%2F&code=AB12-cd&brainId=brain-attic&name=%20Attic%20"
    );

    assert.isTrue(Result.isSuccess(parsed));

    if (Result.isSuccess(parsed)) {
      assert.deepStrictEqual(parsed.success, {
        url: urlOf("https://brain.example.test"),
        code: "AB12-cd",
        brainId: Option.some(ATTIC),
        name: Option.some("Attic"),
      });
    }
  });

  it("reads a link that names neither brain nor name", () => {
    const parsed = parsePairingUri(
      "cairn://pair?url=http://brain.example.test:3774&code=123456"
    );

    assert.isTrue(Result.isSuccess(parsed));

    if (Result.isSuccess(parsed)) {
      assert.isTrue(Option.isNone(parsed.success.brainId));
      assert.isTrue(Option.isNone(parsed.success.name));
    }
  });

  const refusals: ReadonlyArray<readonly [string, string]> = [
    ["https://brain.example.test/pair?code=1", "not_a_pairing_link"],
    [
      "cairn://unpair?url=https://brain.example.test&code=1",
      "not_a_pairing_link",
    ],
    ["%%%", "not_a_pairing_link"],
    ["cairn://pair?code=123456", "bad_brain_url"],
    ["cairn://pair?url=javascript:alert(1)&code=123456", "bad_brain_url"],
    ["cairn://pair?url=https://brain.example.test", "missing_code"],
    ["cairn://pair?url=https://brain.example.test&code=%20", "missing_code"],
    ["cairn://pair?url=https://brain.example.test&code=a%20b", "bad_code"],
    [
      `cairn://pair?url=https://brain.example.test&code=${"7".repeat(33)}`,
      "bad_code",
    ],
    [
      "cairn://pair?url=https://brain.example.test&code=1&brainId=%2Fslash",
      "bad_brain_id",
    ],
  ];

  it.each(refusals)("refuses %s as %s", (raw, reason) => {
    const parsed = parsePairingUri(raw);

    assert.isTrue(Result.isFailure(parsed));

    if (Result.isFailure(parsed)) {
      assert.strictEqual(parsed.failure.reason, reason);
    }
  });
});

describe("parseRoute and formatRoute", () => {
  const thread = ThreadId.make("thread-1");

  const routes: ReadonlyArray<Route> = [
    Route.Home(),
    Route.Onboarding(),
    Route.BrainHome({ brainId: ATTIC }),
    Route.Thread({
      brainId: ATTIC,
      threadId: thread,
      approvalId: Option.none(),
    }),
    Route.Thread({
      brainId: STUDIO,
      threadId: ThreadId.make("a:b.c_d-e"),
      approvalId: Option.none(),
    }),
    Route.Thread({
      brainId: ATTIC,
      threadId: thread,
      approvalId: Option.some(ApprovalId.make("call:1.a_b-c")),
    }),
    Route.Usage({ brainId: STUDIO }),
    Route.Scheduled({ brainId: STUDIO }),
    Route.Settings({ brainId: STUDIO }),
  ];

  it.each(routes)("round-trips $_tag through its path and hash", (route) => {
    assert.deepStrictEqual(parseRoute(formatRoute(route)), route);
    assert.deepStrictEqual(parseRoute(`#${formatRoute(route)}`), route);
  });

  it("ignores a query string and a fragment", () => {
    assert.deepStrictEqual(
      parseRoute("/b/brain-attic/t/thread-1?focus=1#end"),
      Route.Thread({
        brainId: ATTIC,
        threadId: thread,
        approvalId: Option.none(),
      })
    );
  });

  it("opens the thread without a request its address names badly", () => {
    for (const query of [
      "?approval=",
      "?approval",
      "?approval=%",
      "?approval=%2E%2E%2Fhome",
      "?approval=a%20b",
      `?approval=${"a".repeat(129)}`,
      "?Approval=approval-1",
      "#?approval=approval-1",
    ]) {
      assert.deepStrictEqual(
        parseRoute(`/b/brain-attic/t/thread-1${query}`),
        Route.Thread({
          brainId: ATTIC,
          threadId: thread,
          approvalId: Option.none(),
        }),
        query
      );
    }
  });

  it("names the brain a route belongs to", () => {
    assert.deepStrictEqual(
      brainOfRoute(
        Route.Thread({
          brainId: ATTIC,
          threadId: thread,
          approvalId: Option.none(),
        })
      ),
      Option.some(ATTIC)
    );
    assert.isTrue(Option.isNone(brainOfRoute(Route.Home())));
  });

  const malformed: ReadonlyArray<string> = [
    "/b",
    "/b/%E0%A4%A",
    "/b/%2F",
    "/b/brain-attic/t",
    "/b/brain-attic/t/%20bad",
    "/b/brain-attic/t/thread-1/extra",
    "/b/brain-attic/usage/extra",
    "/b/brain-attic/elsewhere",
    "/onboarding/extra",
    "/nowhere",
  ];

  it.each(malformed)("treats %s as not found without throwing", (path) => {
    assert.strictEqual(parseRoute(path)._tag, "NotFound");
  });
});

describe(ClientSettings, () => {
  it.effect("starts from the defaults and persists a patch", () =>
    Effect.gen(function* () {
      const store = yield* Layer.build(KeyValueStore.layerMemory);
      const fresh = ClientSettings.layerNoDeps.pipe(
        Layer.provide(Layer.succeedContext(store))
      );

      const first = yield* Effect.gen(function* () {
        const settings = yield* ClientSettings;
        const initial = yield* settings.get;
        const patched = yield* settings.update({
          theme: "light",
          fontScale: 1.15,
        });

        return { initial, patched };
      }).pipe(Effect.provide(fresh));

      assert.deepStrictEqual(first.initial, DEFAULT_SETTINGS);
      assert.deepStrictEqual(first.patched, {
        ...DEFAULT_SETTINGS,
        theme: "light",
        fontScale: 1.15,
      });

      const reread = yield* Effect.flatMap(
        ClientSettings,
        (settings) => settings.get
      ).pipe(Effect.provide(fresh));

      assert.deepStrictEqual(reread, first.patched);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses a font scale outside its range and keeps the old one",
    () =>
      Effect.gen(function* () {
        const settings = yield* ClientSettings;
        const refused = yield* Effect.flip(settings.update({ fontScale: 3 }));

        assert.strictEqual(refused.reason, "encoding");
        assert.strictEqual((yield* settings.get).fontScale, 1);
      }).pipe(Effect.provide(ClientSettings.layerTest))
  );

  it.effect("uses the defaults when the saved settings do not decode", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      yield* store.set(CLIENT_SETTINGS_KEY, JSON.stringify({ theme: "sepia" }));

      const settings = yield* Effect.provide(
        ClientSettings,
        ClientSettings.layerNoDeps
      );

      assert.deepStrictEqual(yield* settings.get, DEFAULT_SETTINGS);
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it("applies the settings to the document root", () => {
    const root = document.createElement("html");

    applyClientSettings(root, {
      theme: "light",
      sendShortcut: "mod-enter",
      followUp: "queue",
      timestampFormat: "clock",
      toolVisibility: "showAll",
      chatWidth: "wide",
      sounds: "on",
      diffLayout: "split",
      composerCollapsed: true,
      fontScale: 1.2,
      panelWidth: 560,
      sidebarWidth: 256,
      sidebarHidden: false,
      advancedSettingsOpen: false,
      thinkingByModel: {},
      keyBindings: {},
      terminalFontFamily: "",
      terminalFontSize: 13,
    });

    assert.isFalse(root.classList.contains("dark"));
    assert.strictEqual(root.dataset.theme, "light");
    assert.strictEqual(root.dataset.sendShortcut, "mod-enter");
    assert.strictEqual(root.dataset.timestampFormat, "clock");
    assert.strictEqual(root.dataset.chatWidth, "wide");
    assert.strictEqual(root.dataset.composerCollapsed, "true");
    assert.strictEqual(root.dataset.diffLayout, "split");
    assert.strictEqual(root.style.getPropertyValue("--font-scale"), "1.2");
    assert.strictEqual(root.style.fontSize, "120%");

    applyClientSettings(root, DEFAULT_SETTINGS);

    assert.isTrue(root.classList.contains("dark"));
    assert.strictEqual(root.dataset.theme, "dark");
    assert.strictEqual(root.dataset.composerCollapsed, "false");
    assert.strictEqual(root.dataset.diffLayout, "unified");
    assert.strictEqual(root.style.fontSize, "100%");
  });
});
