import { PROTOCOL_VERSION } from "@cairn/protocol/Rpc";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { vi } from "vitest";

import { socketUrl } from "../connection/Connection.ts";
import { BOOT_ELEMENT_ID } from "../shell/ShellStore.ts";
import { earlySocketUrl } from "./EarlySocket.ts";
import { requestsBefore } from "./LoadMark.ts";
import {
  checkServerBuild,
  readPageBuild,
  RELOADED_FOR_KEY,
  shouldReload,
} from "./StaleBuild.ts";

const buildAnswer = () => Response.json({ build: "bbbbbbbbbbbb" });

describe("stale build", () => {
  it("reloads once for a server build other than the page's", () => {
    assert.isTrue(shouldReload(Option.some("aaa"), "bbb", Option.none()));
    assert.isFalse(shouldReload(Option.some("aaa"), "bbb", Option.some("bbb")));
    assert.isTrue(shouldReload(Option.some("aaa"), "ccc", Option.some("bbb")));
  });

  it("never reloads for the same build or without boot JSON", () => {
    assert.isFalse(shouldReload(Option.some("aaa"), "aaa", Option.none()));
    assert.isFalse(shouldReload(Option.none(), "bbb", Option.none()));
  });

  it.effect("reads the page build from the boot JSON", () =>
    Effect.gen(function* () {
      const element = document.createElement("script");

      element.id = BOOT_ELEMENT_ID;
      element.type = "application/json";
      element.textContent = JSON.stringify({
        shell: { snapshotSequence: 0, projects: [], threads: [] },
        protocol: PROTOCOL_VERSION,
        build: "0123456789ab",
        vapidPublicKey: null,
      });
      document.head.append(element);

      const withBoot = yield* readPageBuild;

      element.textContent = "null";

      const withNull = yield* readPageBuild;

      element.remove();

      assert.deepStrictEqual(withBoot, Option.some("0123456789ab"));
      assert.deepStrictEqual(withNull, Option.none());
    })
  );

  it.effect(
    "asks `GET /api/build` over HTTP and reloads once for the build it answers",
    () =>
      Effect.gen(function* () {
        const element = document.createElement("script");

        element.id = BOOT_ELEMENT_ID;
        element.type = "application/json";
        element.textContent = JSON.stringify({ build: "aaaaaaaaaaaa" });
        document.head.append(element);
        sessionStorage.removeItem(RELOADED_FOR_KEY);

        const fetchBuild = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(buildAnswer())
          .mockResolvedValueOnce(buildAnswer());

        vi.stubGlobal("fetch", fetchBuild);

        const reload = vi.spyOn(location, "reload").mockReturnValue();

        yield* checkServerBuild;
        yield* checkServerBuild;

        const asked = fetchBuild.mock.calls.map(([input]) => input);
        const reloadedFor = sessionStorage.getItem(RELOADED_FOR_KEY);
        const reloads = reload.mock.calls.length;

        element.remove();
        sessionStorage.removeItem(RELOADED_FOR_KEY);
        reload.mockRestore();
        vi.unstubAllGlobals();

        assert.deepStrictEqual(asked, ["/api/build", "/api/build"]);
        assert.strictEqual(reloads, 1);
        assert.strictEqual(reloadedFor, "bbbbbbbbbbbb");
      })
  );
});

describe("early socket", () => {
  it("dials the URL the connection dials", () => {
    for (const origin of [
      "https://code.gneiss.run",
      "http://127.0.0.1:41234",
    ]) {
      assert.strictEqual(earlySocketUrl(origin), socketUrl(origin));
    }
  });
});

describe("requests before interactive", () => {
  it("counts the document, earlier resources and an early socket", () => {
    assert.strictEqual(requestsBefore([12, 40, 380, 900], 400, true), 5);
    assert.strictEqual(requestsBefore([12, 40, 380, 900], 400, false), 4);
    assert.strictEqual(requestsBefore([], 100, false), 1);
  });
});
