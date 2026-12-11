import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ProjectId } from "@cairn/domain/Ids";
import { Title } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema } from "effect";

import { FolderFiles } from "../src/workspace/FolderFiles.ts";
import {
  findProjectFavicon,
  iconCandidatesOf,
  iconHrefsOf,
  MAX_FAVICON_BYTES,
} from "../src/workspace/ProjectFavicon.ts";
import {
  bearer,
  bootBrain,
  eventually,
  pairDevice,
  postJson,
  withApi,
} from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const FilesLayer = Layer.mergeAll(
  FolderFiles.layer.pipe(Layer.provide(NodeServices.layer)),
  NodeServices.layer
);

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
);

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

const Ticket = Schema.Struct({ ticket: Schema.String });

interface Tree {
  readonly dir: string;
  readonly outside: string;
}

const treeOf = Effect.gen(function* () {
  const dir = yield* tempDir("cairn-favicon-");
  const outside = path.join(dir, "outside");

  mkdirSync(outside);
  writeFileSync(path.join(outside, "far.png"), PNG_1X1);

  return { dir, outside } satisfies Tree;
});

const projectIn = (
  tree: Tree,
  name: string,
  files: Readonly<Record<string, string | Uint8Array>>
): string => {
  const root = path.join(tree.dir, name);

  mkdirSync(root, { recursive: true });

  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  }

  return root;
};

const foundOf = (root: string) =>
  findProjectFavicon(root).pipe(
    Effect.map(
      Option.map((icon) => ({
        relative: icon.relative,
        mimeType: icon.mimeType,
        size: icon.bytes.length,
      }))
    )
  );

describe("finding a project's favicon", () => {
  it.live("finds public/favicon.svg among the well-known names", () =>
    Effect.gen(function* () {
      const tree = yield* treeOf;
      const root = projectIn(tree, "garden", { "public/favicon.svg": SVG });

      expect(yield* foundOf(root)).toStrictEqual(
        Option.some({
          relative: "public/favicon.svg",
          mimeType: "image/svg+xml",
          size: SVG.length,
        })
      );
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live(
    "follows an icon link in index.html, skipping one inside a comment",
    () =>
      Effect.gen(function* () {
        const tree = yield* treeOf;
        const root = projectIn(tree, "shed", {
          "index.html": [
            "<!doctype html><html><head>",
            '<!-- <link rel="icon" href="/old.png"> -->',
            "<link rel='stylesheet' href='/site.css'>",
            '<link href="/brand/mark.png?v=2" rel="shortcut icon">',
            "</head></html>",
          ].join("\n"),
          "old.png": PNG_1X1,
          "public/brand/mark.png": PNG_1X1,
        });

        expect(yield* foundOf(root)).toStrictEqual(
          Option.some({
            relative: "public/brand/mark.png",
            mimeType: "image/png",
            size: PNG_1X1.length,
          })
        );
      }).pipe(Effect.provide(FilesLayer))
  );

  it.live(
    "refuses an icon outside the project's folder, by a link or by a symlink, and anything that is not an image",
    () =>
      Effect.gen(function* () {
        const tree = yield* treeOf;
        const root = projectIn(tree, "porch", {
          "index.html": [
            '<link rel="icon" href="../outside/far.png">',
            `<link rel="icon" href="${path.join(tree.outside, "far.png")}">`,
            '<link rel="icon" href="/notes.txt">',
            '<link rel="icon" href="https://example.com/icon.png">',
          ].join("\n"),
          "notes.txt": "not an image",
        });

        mkdirSync(path.join(root, "public"));
        symlinkSync(
          path.join(tree.outside, "far.png"),
          path.join(root, "public", "favicon.png")
        );

        expect(yield* foundOf(root)).toStrictEqual(Option.none());
      }).pipe(Effect.provide(FilesLayer))
  );

  it.live("passes over an icon larger than the bound", () =>
    Effect.gen(function* () {
      const tree = yield* treeOf;
      const root = projectIn(tree, "barn", {
        "favicon.png": new Uint8Array(MAX_FAVICON_BYTES + 1),
        "assets/logo.png": PNG_1X1,
      });

      expect(yield* foundOf(root)).toStrictEqual(
        Option.some({
          relative: "assets/logo.png",
          mimeType: "image/png",
          size: PNG_1X1.length,
        })
      );
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live("finds nothing in a project with no icon", () =>
    Effect.gen(function* () {
      const tree = yield* treeOf;
      const root = projectIn(tree, "field", { "README.md": "# Field\n" });

      expect(yield* foundOf(root)).toStrictEqual(Option.none());
    }).pipe(Effect.provide(FilesLayer))
  );

  it("reads icon links and where their hrefs may point", () => {
    assert.deepStrictEqual(
      iconHrefsOf(
        `<link rel="apple-touch-icon" href="/apple.png"><LINK REL=ICON HREF=/a%20b.svg><link rel="preload" href="/x.png">`
      ),
      ["/a%20b.svg"]
    );
    assert.deepStrictEqual(iconCandidatesOf("/a%20b.svg", "index.html"), [
      "public/a b.svg",
      "a b.svg",
    ]);
    assert.deepStrictEqual(iconCandidatesOf("icon.png", "src/index.html"), [
      "public/icon.png",
      "icon.png",
      "src/icon.png",
    ]);
    assert.deepStrictEqual(
      iconCandidatesOf("data:image/png;base64,AAAA", "index.html"),
      []
    );
  });
});

const fetchRaw = (url: string, headers: Record<string, string> = {}) =>
  Effect.promise(async () => {
    const response = await fetch(url, { headers });

    return {
      status: response.status,
      type: response.headers.get("content-type"),
      nosniff: response.headers.get("x-content-type-options"),
      policy: response.headers.get("content-security-policy"),
      body: await response.text(),
    };
  });

describe("serving a project's favicon", () => {
  it.live(
    "serves the icon to a device by bearer or by a one-use ticket, and answers 404 for a project with none",
    () =>
      Effect.gen(function* () {
        const tree = yield* treeOf;
        const garden = projectIn(tree, "garden", { "favicon.svg": SVG });
        const field = projectIn(tree, "field", { "README.md": "# Field\n" });
        const brain = yield* bootBrain({
          dataDir: path.join(tree.dir, "brain"),
        });
        const device = yield* pairDevice(brain, "Favicon laptop");
        const base = brain.server.baseUrl;
        const GARDEN = ProjectId.make("p-favicon-garden");
        const FIELD = ProjectId.make("p-favicon-field");
        const faviconOf = (projectId: ProjectId) =>
          `${base}/api/projects/${projectId}/favicon`;

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId: GARDEN,
              title: Title.make("Garden"),
              root: garden,
              isScratch: false,
            });
            yield* api.AddProject({
              projectId: FIELD,
              title: Title.make("Field"),
              root: field,
              isScratch: false,
            });
          })
        );

        const byBearer = yield* eventually(
          "the garden's favicon to be served",
          fetchRaw(faviconOf(GARDEN), bearer(device.token)),
          (reply) => reply.status === 200
        );
        const { ticket } = yield* Schema.decodeUnknownEffect(Ticket)(
          (yield* postJson(
            `${base}/api/auth/ws-ticket`,
            {},
            bearer(device.token)
          )).body
        );
        const byTicket = yield* fetchRaw(
          `${faviconOf(GARDEN)}?ticket=${ticket}`
        );
        const spentTicket = yield* fetchRaw(
          `${faviconOf(GARDEN)}?ticket=${ticket}`
        );
        const anonymous = yield* fetchRaw(faviconOf(GARDEN));
        const none = yield* fetchRaw(faviconOf(FIELD), bearer(device.token));
        const unknown = yield* fetchRaw(
          faviconOf(ProjectId.make("p-nobody")),
          bearer(device.token)
        );

        expect({
          byBearer,
          byTicket: byTicket.status,
          spentTicket: spentTicket.status,
          anonymous: anonymous.status,
          none: none.status,
          unknown: unknown.status,
        }).toStrictEqual({
          byBearer: {
            status: 200,
            type: "image/svg+xml",
            nosniff: "nosniff",
            policy: "sandbox",
            body: SVG,
          },
          byTicket: 200,
          spentTicket: 401,
          anonymous: 401,
          none: 404,
          unknown: 404,
        });
      }),
    E2E_LIMIT
  );
});
