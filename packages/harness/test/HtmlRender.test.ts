import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import path from "node:path";

import {
  HTML_PREVIEW_TOOL,
  HTML_RENDER_TOOL,
  htmlRenderOfDetails,
} from "@cairn/domain/HtmlRender";
import { ThreadId } from "@cairn/domain/Ids";
import type { AttachmentRef, PermissionMode } from "@cairn/domain/Types";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer, Option } from "effect";
import type { Scope } from "effect";
import { SecureRandom } from "effect/crypto";

import { AttachmentStore } from "../src/attachments/AttachmentStore.ts";
import type { AttachmentStoreError } from "../src/attachments/AttachmentStore.ts";
import {
  CHROMIUM_CANDIDATES,
  HtmlBrowser,
} from "../src/html/HeadlessChrome.ts";
import {
  injectBootstrap,
  isImageBytes,
  localImagesOf,
  MAX_IMAGE_BYTES,
  viewportHeightUnitOf,
} from "../src/html/HtmlPage.ts";
import { HtmlRender, HtmlRenderRegistrar } from "../src/html/HtmlRender.ts";
import { isLocalAddress, publicAddressOf } from "../src/html/PublicProxy.ts";
import type { AddressOf } from "../src/html/PublicProxy.ts";
import {
  permissionsOf,
  runTurn,
  specOf,
  startKit,
  tempDir,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
  0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0,
  13, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0,
  0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0, 0, 0, 0, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

const hasChromium = CHROMIUM_CANDIDATES.some((candidate) =>
  existsSync(candidate)
);

const renderLayer = (attachments: string, registered: Array<AttachmentRef>) => {
  const store = AttachmentStore.layerAt(attachments).pipe(
    Layer.provide(NodeServices.layer)
  );

  return HtmlRender.layerNoDeps.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        HtmlBrowser.layerNoDeps,
        Layer.succeed(
          HtmlRenderRegistrar,
          HtmlRenderRegistrar.of({
            register: (ref) =>
              Effect.sync(() => {
                registered.push(ref);
              }),
          })
        ),
        SecureRandom.layerWebCrypto,
        store
      )
    ),
    Layer.provideMerge(NodeServices.layer)
  );
};

const withRender = <A, E>(
  use: (
    render: HtmlRender["Service"],
    dirs: { readonly cwd: string; readonly attachments: string },
    registered: ReadonlyArray<AttachmentRef>
  ) => Effect.Effect<A, E, Scope.Scope>
): Effect.Effect<A, E | AttachmentStoreError, Scope.Scope> =>
  Effect.gen(function* () {
    const root = yield* tempDir;
    const cwd = path.join(root, "thread");
    const attachments = path.join(root, "attachments");
    const registered: Array<AttachmentRef> = [];

    mkdirSync(cwd, { recursive: true });
    mkdirSync(attachments, { recursive: true });

    const services = yield* Layer.build(renderLayer(attachments, registered));
    const render = Context.get(services, HtmlRender);

    return yield* use(render, { cwd, attachments }, registered);
  });

const prepared = (render: HtmlRender["Service"], html: string, cwd: string) =>
  Effect.flip(render.prepare({ html, imageFolder: Option.some(cwd) }));

describe("html page preparation", () => {
  it("finds viewport height units only in CSS", () => {
    assert.deepStrictEqual(
      viewportHeightUnitOf("<style>main{min-height:100vh}</style>"),
      Option.some("100vh")
    );
    assert.deepStrictEqual(
      viewportHeightUnitOf('<div style="height: 50dvh"></div>'),
      Option.some("50dvh")
    );
    assert.deepStrictEqual(
      viewportHeightUnitOf("<p>Use 100vh with care</p>"),
      Option.none()
    );
    assert.deepStrictEqual(
      viewportHeightUnitOf("<style>main{width:100vw}</style>"),
      Option.none()
    );
  });

  it("finds local image paths in attributes, CSS and scripts", () => {
    const html =
      '<img src="/data/a.png"><div style="background:url(/data/b.webp)"></div><script>const c = `/data/c.svg`; const remote = "https://x.test/d.png";</script>';

    assert.deepStrictEqual(
      localImagesOf(html).map((reference) => reference.path),
      ["/data/a.png", "/data/b.webp", "/data/c.svg"]
    );
  });

  it("checks image bytes by their magic numbers", () => {
    assert.isTrue(isImageBytes(PNG));
    assert.isTrue(
      isImageBytes(new TextEncoder().encode('<?xml version="1.0"?><svg></svg>'))
    );
    assert.isFalse(isImageBytes(new TextEncoder().encode("not an image")));
  });

  it("injects the theme and bootstrap into the head", () => {
    const html = injectBootstrap(
      '<!doctype html><html><head><title>t</title></head><body><script>const s = "<head>";</script></body></html>'
    );
    assert.isTrue(
      html.startsWith(
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport"'
      )
    );
    assert.strictEqual(html.split('<style id="cairn-theme">').length, 2);
    assert.include(html, 'const s = "<head>";');
    assert.isBelow(
      html.indexOf('<style id="cairn-theme">'),
      html.indexOf("<title>")
    );
    assert.include(html, "ui/notifications/size-changed");
    assert.include(
      injectBootstrap("<p>bare</p>"),
      '<!doctype html><head><meta charset="utf-8">'
    );
  });

  it.effect("refuses viewport height units with a fix", () =>
    withRender((render, { cwd }) =>
      Effect.map(
        prepared(render, "<style>.hero{height:100svh}</style>", cwd),
        (refusal) => {
          assert.include(refusal.message, "100svh");
          assert.include(refusal.message, "fixed pixel heights");
        }
      )
    ).pipe(Effect.scoped)
  );

  it.effect("inlines images from the thread folder and the attachments", () =>
    withRender((render, { cwd, attachments }) =>
      Effect.gen(function* () {
        writeFileSync(path.join(cwd, "shot.png"), PNG);
        writeFileSync(path.join(attachments, "att-1"), PNG);
        writeFileSync(path.join(attachments, "att-1.png"), PNG);

        const html = yield* render.prepare({
          html: `<img src="${path.join(cwd, "shot.png")}"><i style="background:url(${path.join(attachments, "att-1.png")})"></i>`,
          imageFolder: Option.some(cwd),
        });

        assert.notInclude(html, path.join(cwd, "shot.png"));
        assert.include(
          html,
          `src="data:image/png;base64,${Buffer.from(PNG).toString("base64")}"`
        );
        assert.include(html, "url(data:image/png;base64,");
      })
    ).pipe(Effect.scoped)
  );

  it.effect(
    "inlines only attached images for a page with no image folder",
    () =>
      withRender((render, { cwd, attachments }) =>
        Effect.gen(function* () {
          writeFileSync(path.join(cwd, "shot.png"), PNG);
          writeFileSync(path.join(attachments, "att-2.png"), PNG);

          const attached = yield* render.prepare({
            html: `<img src="${path.join(attachments, "att-2.png")}">`,
            imageFolder: Option.none(),
          });
          const refused = yield* Effect.flip(
            render.prepare({
              html: `<img src="${path.join(cwd, "shot.png")}">`,
              imageFolder: Option.none(),
            })
          );

          assert.deepStrictEqual(
            {
              attachedInlined: attached.includes("data:image/png;base64,"),
              refused: refused.message.includes(
                "is not one of the brain's attachments"
              ),
            },
            { attachedInlined: true, refused: true }
          );
        })
      ).pipe(Effect.scoped)
  );

  it.effect(
    "refuses images outside the thread folder, links out, and fakes",
    () =>
      withRender((render, { cwd }) =>
        Effect.gen(function* () {
          const outside = path.join(path.dirname(cwd), "outside.png");

          writeFileSync(outside, PNG);
          writeFileSync(path.join(cwd, "fake.png"), "plain text");
          mkdirSync(path.join(cwd, "links"), { recursive: true });

          symlinkSync(outside, path.join(cwd, "links", "in.png"));

          const far = yield* prepared(render, `<img src="${outside}">`, cwd);
          const linked = yield* prepared(
            render,
            `<img src="${path.join(cwd, "links", "in.png")}">`,
            cwd
          );
          const fake = yield* prepared(
            render,
            `<img src="${path.join(cwd, "fake.png")}">`,
            cwd
          );
          const missing = yield* prepared(
            render,
            `<img src="${path.join(cwd, "gone.png")}">`,
            cwd
          );

          assert.include(far.message, "outside the thread's folder");
          assert.include(linked.message, "outside the thread's folder");
          assert.include(fake.message, "bytes are not one");
          assert.include(missing.message, "does not exist");
        })
      ).pipe(Effect.scoped)
  );

  it.effect("refuses an image over the size limit", () =>
    withRender((render, { cwd }) =>
      Effect.gen(function* () {
        const big = new Uint8Array(MAX_IMAGE_BYTES + 1);

        big.set(PNG);
        writeFileSync(path.join(cwd, "big.png"), big);

        const error = yield* prepared(
          render,
          `<img src="${path.join(cwd, "big.png")}">`,
          cwd
        );

        assert.include(error.message, "larger than 10 MiB");
      })
    ).pipe(Effect.scoped)
  );
});

describe("public proxy", () => {
  it("blocks loopback, private, link-local and mapped addresses", () => {
    for (const local of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::ffff:10.0.0.1",
      "::",
      "fe80::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "64:ff9b::7f00:1",
      "2002:c0a8:0101::1",
    ]) {
      assert.isTrue(isLocalAddress(local), local);
    }

    for (const remote of [
      "1.1.1.1",
      "93.184.216.34",
      "2606:4700::1111",
      "::ffff:1.1.1.1",
    ]) {
      assert.isFalse(isLocalAddress(remote), remote);
    }
  });

  it.effect("refuses names that resolve to the host", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* publicAddressOf("localhost"),
        Option.none()
      );
      assert.deepStrictEqual(
        yield* publicAddressOf("127.0.0.1"),
        Option.none()
      );
    })
  );
});

interface LoopbackServer {
  readonly port: number;
  readonly hits: ReadonlyArray<string>;
  readonly server: Server;
}

const loopbackServer = Effect.acquireRelease(
  Effect.callback<LoopbackServer>((resume) => {
    const hits: Array<string> = [];
    const server = createServer((request, response) => {
      hits.push(request.url ?? "");
      response.end("ok");
    });

    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      resume(
        Effect.succeed({
          port:
            address !== null && typeof address === "object" ? address.port : 0,
          hits,
          server,
        })
      );
    });
  }),
  ({ server }) =>
    Effect.sync(() => {
      server.close();
    })
);

describe.runIf(hasChromium)("headless render", () => {
  it.effect(
    "captures a page, its height and its console, and blocks loopback",
    () =>
      withRender((render, { cwd }) =>
        Effect.gen(function* () {
          const server = yield* loopbackServer;
          const capture = yield* render.preview({
            html: `<!doctype html><html><head></head><body><div style="height:300px;background:var(--chart-1)"></div><img src="http://127.0.0.1:${String(server.port)}/health.png" onerror="console.log('loopback blocked')" onload="console.log('loopback reached')"><script>console.warn('hello from the page'); window.addEventListener('load', () => { throw new Error('boom'); });</script></body></html>`,
            imageFolder: Option.some(cwd),
            network: "public",
            width: Option.some(400),
            appearance: Option.some("light"),
          });

          assert.strictEqual(capture.width, 400);
          assert.isAtLeast(capture.contentHeight, 300);
          assert.isAtMost(capture.contentHeight, 340);
          assert.isTrue(capture.png.startsWith("iVBORw0KGgo"));
          assert.deepInclude(capture.consoleMessages, {
            level: "warning",
            text: "hello from the page",
          });
          assert.deepInclude(capture.consoleMessages, {
            level: "log",
            text: "loopback blocked",
          });
          assert.isTrue(
            capture.consoleMessages.some(
              (message) =>
                message.level === "error" && message.text.includes("boom")
            )
          );
          assert.deepStrictEqual(server.hits, []);
        })
      ).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "publishes a page measured at the plan widths",
    () =>
      withRender((render, { cwd, attachments }, registered) =>
        Effect.gen(function* () {
          const published = yield* render.publish({
            html: `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:0">${'<div style="height:100px"></div>'.repeat(
              6
            )}</div>`,
            imageFolder: Option.some(cwd),
            network: "public",
            title: "  Grid  ",
            height: 5000,
            threadId: ThreadId.make("thr_render"),
            callId: "call_1",
          });
          const { ref } = published;
          const byWidth = new Map(ref.heights);

          assert.deepStrictEqual(published.measureFailure, Option.none());
          assert.strictEqual(ref.title, "Grid");
          assert.strictEqual(ref.height, 2000);
          assert.strictEqual(byWidth.get(320), 600);
          assert.strictEqual(byWidth.get(430), 300);
          assert.strictEqual(byWidth.get(640), 200);
          assert.strictEqual(registered.length, 1);
          assert.strictEqual(registered[0]?.kind, "html");
          assert.strictEqual(registered[0]?.name, "Grid.html");
          assert.isTrue(existsSync(path.join(attachments, ref.attachmentId)));
        })
      ).pipe(Effect.scoped),
    testLimit(30_000)
  );
});

const resultEntries = (entries: ReadonlyArray<EntryRecord>) =>
  entries.filter((entry) => entry.kind === "pi.tool-result");

describe("html tools", () => {
  it.effect(
    "render returns a reference the web draws, and errors stay tool errors",
    () =>
      Effect.gen(function* () {
        const registered: Array<AttachmentRef> = [];
        const kit = yield* startKit({
          htmlRegistrar: Layer.succeed(
            HtmlRenderRegistrar,
            HtmlRenderRegistrar.of({
              register: (ref) =>
                Effect.sync(() => {
                  registered.push(ref);
                }),
            })
          ),
        });
        const { pi } = yield* kit.current;
        const threadId = thread("thr_html");

        yield* pi.createConversation(
          specOf(threadId, kit.dir, permissionsOf("approval-required"))
        );
        kit.faux.setResponses([
          toolTurn([
            [
              HTML_RENDER_TOOL,
              { html: "<p>Hello</p>", title: "Hello", height: 120 },
            ],
          ]),
          toolTurn([
            [
              HTML_PREVIEW_TOOL,
              { html: "<style>main{height:100vh}</style><main></main>" },
            ],
          ]),
          textTurn("done"),
        ]);

        const entries = yield* runTurn(pi, threadId, "req_1", "show me");
        const texts = toolResultTexts(entries);
        const [rendered, previewed] = resultEntries(entries).map((entry) =>
          (entry.model ?? []).find((message) => message.role === "toolResult")
        );
        const ref = htmlRenderOfDetails(rendered?.details);

        assert.include(
          texts[0],
          'Shown to the reader above your reply as "Hello"'
        );
        assert.isTrue(Option.isSome(ref));
        assert.strictEqual(
          Option.getOrThrow(ref).attachmentId,
          registered[0]?.id
        );
        assert.strictEqual(Option.getOrThrow(ref).height, 120);
        assert.isTrue(previewed?.isError);
        assert.include(texts[1], "100vh");
      }).pipe(Effect.scoped),
    testLimit(40_000)
  );
});

const STAND_IN_HOST = "public-host.example";

const standInPublicHost: AddressOf = (host) =>
  host === STAND_IN_HOST ? Effect.succeedSome("127.0.0.1") : Effect.succeedNone;

describe.runIf(hasChromium)("page network by permission mode", () => {
  it.effect(
    "gives a read-only thread's previews and renders no network, while a writable thread's page reaches a public host",
    () =>
      Effect.gen(function* () {
        const host = yield* loopbackServer;
        const kit = yield* startKit({
          publicAddress: standInPublicHost,
        });
        const { pi } = yield* kit.current;
        const origin = `http://${STAND_IN_HOST}:${String(host.port)}`;
        const page = (who: string) =>
          `<img src="${origin}/${who}/image"><iframe src="${origin}/${who}/frame"></iframe><script>fetch("${origin}/${who}/fetch").catch(() => {});</script>`;
        const hitsBy = (who: string) =>
          host.hits.filter((hit) => hit.startsWith(`/${who}/`)).toSorted();
        const showPages = (who: string, mode: PermissionMode) =>
          Effect.gen(function* () {
            const threadId = thread(`thr_page_${who}`);

            yield* pi.createConversation(
              specOf(threadId, kit.dir, permissionsOf(mode), "scratch")
            );
            kit.faux.setResponses([
              toolTurn([[HTML_PREVIEW_TOOL, { html: page(`${who}-preview`) }]]),
              toolTurn([
                [
                  HTML_RENDER_TOOL,
                  { html: page(`${who}-render`), title: "Page", height: 200 },
                ],
              ]),
              textTurn("done"),
            ]);

            return toolResultTexts(
              yield* runTurn(pi, threadId, `req_${who}`, "show me")
            );
          });

        const readOnly = yield* showPages("readonly", "read-only");
        const writable = yield* showPages("writable", "full-access");

        assert.include(readOnly[0], "Rendered at");
        assert.include(readOnly[1], "Shown to the reader");
        assert.include(writable[0], "Rendered at");
        assert.deepStrictEqual(
          {
            readOnlyPreview: hitsBy("readonly-preview"),
            readOnlyRender: hitsBy("readonly-render"),
            writablePreview: hitsBy("writable-preview"),
          },
          {
            readOnlyPreview: [],
            readOnlyRender: [],
            writablePreview: [
              "/writable-preview/fetch",
              "/writable-preview/frame",
              "/writable-preview/image",
            ],
          }
        );
      }).pipe(Effect.scoped),
    testLimit(60_000)
  );
});
