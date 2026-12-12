import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import { AssetUrlResponse } from "../src/routes/AttachmentRoutes.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  send,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
);

const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");

interface RawReply {
  readonly status: number;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
}

const fetchRaw = (url: string) =>
  Effect.promise(async (): Promise<RawReply> => {
    const response = await fetch(url);

    return {
      status: response.status,
      headers: response.headers,
      bytes: new Uint8Array(await response.arrayBuffer()),
    };
  });

const headersOf = (reply: RawReply) => ({
  status: reply.status,
  type: reply.headers.get("content-type"),
  nosniff: reply.headers.get("x-content-type-options"),
  policy: reply.headers.get("content-security-policy"),
});

const SANDBOXED = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

const TEXT_READ = {
  kind: "text",
  path: "src/main.ts",
  sizeBytes: 11,
  truncated: false,
  content: "export {};\n",
};

const fieldOf = (body: unknown, field: string): unknown =>
  Predicate.hasProperty(body, field) ? body[field] : undefined;

const addThread = (
  api: CairnClient,
  ids: { readonly projectId: ProjectId; readonly threadId: ThreadId },
  root: string
) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Files"),
      root,
      isScratch: false,
    });
    yield* api.LaunchProjectThread(
      {
        threadId: ids.threadId,
        projectId: ids.projectId,
        launch: {
          title: Option.none(),
          model: Option.some(FAUX_MODEL),
          workspace: {
            _tag: "ProjectCheckout",
            branch: Option.none(),
            path: Option.none(),
          },
          modeCeiling: "full-access",
          permissions: { mode: "full-access", allow: [] },
          budget: NO_LIMIT_BUDGET,
        },
      },
      { consistency: "strong" }
    );
  });

const mint = (
  brain: Brain,
  token: string,
  threadId: ThreadId,
  file: string,
  download = false
) =>
  postJson(
    `${brain.server.baseUrl}/api/assets/url`,
    { resource: { _tag: "ThreadFile", threadId, path: file }, download },
    bearer(token)
  );

const minted = (
  brain: Brain,
  token: string,
  threadId: ThreadId,
  file: string,
  download = false
) =>
  mint(brain, token, threadId, file, download).pipe(
    Effect.flatMap((reply) =>
      Schema.decodeUnknownEffect(AssetUrlResponse)(reply.body)
    )
  );

describe("thread files end to end", () => {
  it.live(
    "reads, lists and searches a thread's folder and serves its media by signed address",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-files-");
        const root = path.join(dir, "project");
        const outside = path.join(dir, "outside");
        const dataDir = path.join(dir, "brain");
        const ids = {
          projectId: ProjectId.make("p-e2e-files"),
          threadId: ThreadId.make("t-e2e-files"),
        };

        mkdirSync(path.join(root, "src"), { recursive: true });
        mkdirSync(outside);
        writeFileSync(path.join(root, "src", "main.ts"), "export {};\n");
        writeFileSync(path.join(root, "dot.png"), PNG_1X1);
        writeFileSync(path.join(root, "swap.png"), PNG_1X1);
        writeFileSync(path.join(root, "doc.pdf"), PDF);
        writeFileSync(path.join(root, "page.html"), "<script>1</script>");
        writeFileSync(
          path.join(root, "draw.svg"),
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
        );
        writeFileSync(path.join(root, "seeds.db"), Buffer.from([0, 1, 2]));
        writeFileSync(path.join(outside, "far.png"), PNG_1X1);

        const brain = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(brain, "Files laptop");
        const base = brain.server.baseUrl;
        const threadFiles = `${base}/api/threads/${ids.threadId}/files`;

        yield* withApi(brain, device.token, (api) => addThread(api, ids, root));

        const read = yield* eventually(
          "the thread's folder to be known",
          send(`${threadFiles}/read?path=src/main.ts`, {
            headers: bearer(device.token),
          }),
          (reply) => reply.status === 200
        );
        const absolute = yield* send(
          `${threadFiles}/read?path=${encodeURIComponent(path.join(root, "src", "main.ts"))}`,
          { headers: bearer(device.token) }
        );
        const anonymous = yield* send(`${threadFiles}/read?path=src/main.ts`);
        const outsideRead = yield* send(
          `${threadFiles}/read?path=${encodeURIComponent(path.join(outside, "far.png"))}`,
          { headers: bearer(device.token) }
        );
        const missing = yield* send(`${threadFiles}/read?path=nope.ts`, {
          headers: bearer(device.token),
        });
        const noPath = yield* send(`${threadFiles}/read`, {
          headers: bearer(device.token),
        });
        const unknownThread = yield* send(
          `${base}/api/threads/t-nobody/files/read?path=a`,
          { headers: bearer(device.token) }
        );
        const listing = yield* send(`${threadFiles}/list?path=src`, {
          headers: bearer(device.token),
        });
        const notFolder = yield* send(`${threadFiles}/list?path=dot.png`, {
          headers: bearer(device.token),
        });
        const threadSearch = yield* send(
          `${threadFiles}/search?q=main&limit=5`,
          {
            headers: bearer(device.token),
          }
        );
        const projectSearch = yield* send(
          `${base}/api/projects/${ids.projectId}/files/search?q=dot`,
          { headers: bearer(device.token) }
        );
        const anonymousSearch = yield* send(
          `${base}/api/projects/${ids.projectId}/files/search?q=dot`
        );

        expect({
          read: read.body,
          absolute: absolute.body,
          listing: listing.body,
          thread: fieldOf(threadSearch.body, "entries"),
          project: fieldOf(projectSearch.body, "entries"),
        }).toStrictEqual({
          read: TEXT_READ,
          absolute: TEXT_READ,
          listing: {
            path: "src",
            parent: "",
            entries: [
              {
                name: "main.ts",
                path: "src/main.ts",
                kind: "file",
                sizeBytes: 11,
              },
            ],
            truncated: false,
          },
          thread: [{ path: "src/main.ts", kind: "file" }],
          project: [{ path: "dot.png", kind: "file" }],
        });

        const image = yield* minted(
          brain,
          device.token,
          ids.threadId,
          "dot.png"
        );
        const pdf = yield* minted(brain, device.token, ids.threadId, "doc.pdf");
        const html = yield* minted(
          brain,
          device.token,
          ids.threadId,
          "page.html"
        );
        const svg = yield* minted(
          brain,
          device.token,
          ids.threadId,
          "draw.svg"
        );
        const swap = yield* minted(
          brain,
          device.token,
          ids.threadId,
          "swap.png"
        );
        const textMint = yield* mint(
          brain,
          device.token,
          ids.threadId,
          "src/main.ts"
        );
        const outsideMint = yield* mint(
          brain,
          device.token,
          ids.threadId,
          "../outside/far.png"
        );
        const binaryDownload = yield* minted(
          brain,
          device.token,
          ids.threadId,
          "seeds.db",
          true
        );
        const textDownload = yield* minted(
          brain,
          device.token,
          ids.threadId,
          "src/main.ts",
          true
        );
        const folderDownload = yield* mint(
          brain,
          device.token,
          ids.threadId,
          "src",
          true
        );
        const outsideDownload = yield* mint(
          brain,
          device.token,
          ids.threadId,
          "../outside/far.png",
          true
        );
        const anonymousMint = yield* postJson(`${base}/api/assets/url`, {
          resource: {
            _tag: "ThreadFile",
            threadId: ids.threadId,
            path: "dot.png",
          },
        });

        const imageServed = yield* fetchRaw(`${base}${image.url}`);
        const pdfServed = yield* fetchRaw(`${base}${pdf.url}`);
        const htmlServed = yield* fetchRaw(`${base}${html.url}`);
        const svgServed = yield* fetchRaw(`${base}${svg.url}`);
        const binaryServed = yield* fetchRaw(`${base}${binaryDownload.url}`);
        const textServed = yield* fetchRaw(`${base}${textDownload.url}`);

        rmSync(path.join(root, "swap.png"));
        symlinkSync(path.join(outside, "far.png"), path.join(root, "swap.png"));

        const swapped = yield* fetchRaw(`${base}${swap.url}`);

        expect({
          anonymous: anonymous.status,
          outside: [outsideRead.status, fieldOf(outsideRead.body, "code")],
          missing: missing.status,
          noPath: noPath.status,
          unknownThread: unknownThread.status,
          notFolder: notFolder.status,
          anonymousSearch: anonymousSearch.status,
          textMint: textMint.status,
          outsideMint: outsideMint.status,
          anonymousMint: anonymousMint.status,
          folderDownload: folderDownload.status,
          outsideDownload: outsideDownload.status,
          swapped: swapped.status,
        }).toStrictEqual({
          anonymous: 401,
          outside: [403, "outside_folder"],
          missing: 404,
          noPath: 400,
          unknownThread: 404,
          notFolder: 409,
          anonymousSearch: 401,
          textMint: 415,
          outsideMint: 403,
          anonymousMint: 401,
          folderDownload: 409,
          outsideDownload: 403,
          swapped: 403,
        });
        expect({
          image: headersOf(imageServed),
          pdf: headersOf(pdfServed),
          html: headersOf(htmlServed),
          svg: headersOf(svgServed),
        }).toStrictEqual({
          image: {
            status: 200,
            type: "image/png",
            nosniff: "nosniff",
            policy: SANDBOXED,
          },
          pdf: {
            status: 200,
            type: "application/pdf",
            nosniff: "nosniff",
            policy: null,
          },
          html: {
            status: 200,
            type: "text/html; charset=utf-8",
            nosniff: "nosniff",
            policy: "sandbox allow-scripts allow-forms",
          },
          svg: {
            status: 200,
            type: "image/svg+xml",
            nosniff: "nosniff",
            policy: SANDBOXED,
          },
        });
        expect([...imageServed.bytes]).toStrictEqual([...PNG_1X1]);
        expect(
          [binaryServed, textServed].map((reply) => ({
            ...headersOf(reply),
            disposition: reply.headers.get("content-disposition"),
            bytes: [...reply.bytes],
          }))
        ).toStrictEqual([
          {
            status: 200,
            type: "application/octet-stream",
            nosniff: "nosniff",
            policy: SANDBOXED,
            disposition: "attachment; filename*=UTF-8''seeds.db",
            bytes: [0, 1, 2],
          },
          {
            status: 200,
            type: "application/octet-stream",
            nosniff: "nosniff",
            policy: SANDBOXED,
            disposition: "attachment; filename*=UTF-8''main.ts",
            bytes: [...Buffer.from("export {};\n")],
          },
        ]);

        yield* brain.stop;
      }),
    E2E_LIMIT
  );
});
