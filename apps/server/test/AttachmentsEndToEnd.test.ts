import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { HTML_RENDER_TOOL } from "@cairn/domain/HtmlRender";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { FauxResponseFactory } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import { signWith } from "../src/auth/SignedTokens.ts";
import {
  AssetUrlResponse,
  HTML_RENDER_POLICY,
  UploadUrlResponse,
} from "../src/routes/AttachmentRoutes.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  send,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const PNG_1X1 = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64"
  )
);

const NOTES = new TextEncoder().encode("# Garden\nnonce heron-55\n");

interface RawReply {
  readonly status: number;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
}

const fetchRaw = (url: string, init: RequestInit = {}) =>
  Effect.promise(async (): Promise<RawReply> => {
    const response = await fetch(url, init);

    return {
      status: response.status,
      headers: response.headers,
      bytes: new Uint8Array(await response.arrayBuffer()),
    };
  });

const codeOf = (body: unknown): unknown =>
  typeof body === "object" && body !== null && "code" in body
    ? body.code
    : undefined;

const addThread = (
  api: CairnClient,
  ids: { readonly projectId: ProjectId; readonly threadId: ThreadId },
  root: string
) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Attachments"),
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

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const uploadUrl = (
  brain: Brain,
  token: string,
  file: {
    readonly name: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
  }
) =>
  postJson(
    `${brain.server.baseUrl}/api/attachments/upload-url`,
    file,
    bearer(token)
  );

const upload = (
  brain: Brain,
  uploadPath: string,
  bytes: Uint8Array,
  mimeType: string
) =>
  send(`${brain.server.baseUrl}${uploadPath}`, {
    method: "POST",
    headers: { "content-type": mimeType },
    body: Buffer.from(bytes),
  });

const uploaded = Effect.fnUntraced(function* (
  brain: Brain,
  token: string,
  name: string,
  mimeType: string,
  bytes: Uint8Array
) {
  const asked = yield* uploadUrl(brain, token, {
    name,
    mimeType,
    sizeBytes: bytes.length,
  });
  const granted = yield* Schema.decodeUnknownEffect(UploadUrlResponse)(
    asked.body
  );
  const stored = yield* upload(brain, granted.uploadPath, bytes, mimeType);

  return { granted, stored };
});

const assetUrl = (
  brain: Brain,
  token: string,
  attachmentId: string,
  variant: string
) =>
  postJson(
    `${brain.server.baseUrl}/api/assets/url`,
    { resource: { _tag: "Attachment", attachmentId, variant } },
    bearer(token)
  ).pipe(
    Effect.flatMap((reply) =>
      Schema.decodeUnknownEffect(AssetUrlResponse)(reply.body)
    )
  );

describe("attachments end to end", () => {
  it.live(
    "uploads files by signed address, sends them with a message and serves them back",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-attachments-");
        const root = path.join(dir, "project");
        const dataDir = path.join(dir, "brain");
        const ids = {
          projectId: ProjectId.make("p-e2e-attach"),
          threadId: ThreadId.make("t-e2e-attach"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(brain, "Attachment laptop");
        const base = brain.server.baseUrl;

        yield* withApi(brain, device.token, (api) => addThread(api, ids, root));
        yield* harnessIdle(brain, ids.threadId);

        const anonymousUrl = yield* postJson(
          `${base}/api/attachments/upload-url`,
          { name: "a.txt", mimeType: "text/plain", sizeBytes: 3 }
        );
        const heic = yield* uploadUrl(brain, device.token, {
          name: "IMG_0001.HEIC",
          mimeType: "image/heic",
          sizeBytes: 100,
        });
        const huge = yield* uploadUrl(brain, device.token, {
          name: "huge.bin",
          mimeType: "application/octet-stream",
          sizeBytes: 51 * 1024 * 1024,
        });

        const image = yield* uploaded(
          brain,
          device.token,
          "dot.png",
          "image/png",
          PNG_1X1
        );
        const notes = yield* uploaded(
          brain,
          device.token,
          "notes.md",
          "text/markdown",
          NOTES
        );
        const replay = yield* upload(
          brain,
          image.granted.uploadPath,
          PNG_1X1,
          "image/png"
        );
        const shortGrant = yield* uploadUrl(brain, device.token, {
          name: "short.txt",
          mimeType: "text/plain",
          sizeBytes: 10,
        }).pipe(
          Effect.flatMap((reply) =>
            Schema.decodeUnknownEffect(UploadUrlResponse)(reply.body)
          )
        );
        const short = yield* upload(
          brain,
          shortGrant.uploadPath,
          new TextEncoder().encode("hello"),
          "text/plain"
        );
        const forged = yield* upload(
          brain,
          "/api/attachments/upload/not-a-token",
          PNG_1X1,
          "image/png"
        );
        const key = new Uint8Array(
          readFileSync(path.join(dataDir, "asset-signing.key"))
        );
        const expiredToken = signWith(key, {
          _tag: "Upload",
          attachmentId: shortGrant.attachmentId,
          name: "late.txt",
          mimeType: "text/plain",
          sizeBytes: 5,
          expiresAt: 1,
        });
        const expired = yield* upload(
          brain,
          `/api/attachments/upload/${expiredToken}`,
          new TextEncoder().encode("hello"),
          "text/plain"
        );

        const seen: Array<string> = [];
        const look: FauxResponseFactory = (context) => {
          seen.push(
            JSON.stringify(
              context.messages.filter((message) => message.role === "user")
            )
          );

          return textTurn("A dot and some notes.");
        };

        Option.map(brain.faux, (handle) => {
          handle.setResponses([look]);
        });

        const messagesUrl = `${base}/api/threads/${ids.threadId}/messages`;
        const attachments = [
          image.granted.attachmentId,
          notes.granted.attachmentId,
        ];
        const sent = yield* postJson(
          messagesUrl,
          { text: "what are these?", attachments, requestId: "req-attach-1" },
          bearer(device.token)
        );

        yield* harnessIdle(brain, ids.threadId);
        yield* eventually(
          "the model to see the attachments",
          Effect.sync(() => seen.length),
          (count) => count > 0
        );

        const resent = yield* postJson(
          messagesUrl,
          { text: "what are these?", attachments, requestId: "req-attach-1" },
          bearer(device.token)
        );
        const missing = yield* postJson(
          messagesUrl,
          { text: "and this?", attachments: ["att-nothing-here"] },
          bearer(device.token)
        );
        const repeated = yield* postJson(
          messagesUrl,
          {
            text: "twice",
            attachments: [
              image.granted.attachmentId,
              image.granted.attachmentId,
            ],
          },
          bearer(device.token)
        );
        const empty = yield* postJson(
          messagesUrl,
          { text: "" },
          bearer(device.token)
        );
        const history = yield* send(
          `${base}/api/threads/${ids.threadId}/history`,
          { headers: bearer(device.token) }
        );
        const status = yield* send(
          `${base}/api/attachments/${image.granted.attachmentId}`,
          { headers: bearer(device.token) }
        );

        const prepared = yield* assetUrl(
          brain,
          device.token,
          image.granted.attachmentId,
          "prepared"
        );
        const original = yield* assetUrl(
          brain,
          device.token,
          notes.granted.attachmentId,
          "original"
        );
        const servedImage = yield* fetchRaw(`${base}${prepared.url}`);
        const servedNotes = yield* fetchRaw(`${base}${original.url}`);
        const noText = yield* postJson(
          `${base}/api/assets/url`,
          {
            resource: {
              _tag: "Attachment",
              attachmentId: image.granted.attachmentId,
              variant: "text",
            },
          },
          bearer(device.token)
        );
        const anonymousAssetUrl = yield* postJson(`${base}/api/assets/url`, {
          resource: {
            _tag: "Attachment",
            attachmentId: image.granted.attachmentId,
            variant: "prepared",
          },
        });
        const forgedAsset = yield* fetchRaw(`${base}/api/assets/nope.nope`);
        const expiredAsset = yield* fetchRaw(
          `${base}/api/assets/${signWith(key, {
            _tag: "Asset",
            resource: {
              _tag: "Attachment",
              attachmentId: image.granted.attachmentId,
              variant: "prepared",
            },
            threadId: Option.none(),
            download: false,
            expiresAt: 1,
          })}`
        );

        yield* brain.stop;

        const modelSaw = seen[0] ?? "";
        const transcript = JSON.stringify(history.body);

        expect({
          anonymousUrl: anonymousUrl.status,
          heic: [heic.status, codeOf(heic.body)],
          huge: [huge.status, codeOf(huge.body)],
          image: image.stored.status,
          notes: notes.stored.status,
          replay: [replay.status, codeOf(replay.body)],
          short: [short.status, codeOf(short.body)],
          forged: forged.status,
          expired: [expired.status, codeOf(expired.body)],
          sent: sent.status,
          resent: resent.status,
          missing: [missing.status, codeOf(missing.body)],
          repeated: repeated.status,
          empty: empty.status,
          modelSawImage: modelSaw.includes('"type":"image"'),
          modelSawNotes: modelSaw.includes("nonce heron-55"),
          modelSawPath: modelSaw.includes(
            path.join(dataDir, "attachments", image.granted.attachmentId)
          ),
          modelSawTyped: modelSaw.includes("what are these?"),
          transcriptTyped: transcript.includes('"typed":"what are these?"'),
          transcriptRefs: attachments.every((id) =>
            transcript.includes(`"id":"${id}"`)
          ),
          status: [
            status.status,
            JSON.stringify(status.body).includes('"state":"claimed"'),
          ],
          servedImage: [
            servedImage.status,
            servedImage.headers.get("content-type"),
            servedImage.headers.get("x-content-type-options"),
            servedImage.headers
              .get("content-security-policy")
              ?.includes("sandbox"),
          ],
          servedNotes: [
            servedNotes.status,
            servedNotes.headers.get("content-type"),
            new TextDecoder().decode(servedNotes.bytes),
          ],
          noText: noText.status,
          anonymousAssetUrl: anonymousAssetUrl.status,
          forgedAsset: forgedAsset.status,
          expiredAsset: expiredAsset.status,
        }).toStrictEqual({
          anonymousUrl: 401,
          heic: [415, "unsupported_type"],
          huge: [413, "too_large"],
          image: 200,
          notes: 200,
          replay: [409, "already_received"],
          short: [400, "size_mismatch"],
          forged: 404,
          expired: [400, "expired"],
          sent: 202,
          resent: 202,
          missing: [409, "attachment_unavailable"],
          repeated: 400,
          empty: 400,
          modelSawImage: true,
          modelSawNotes: true,
          modelSawPath: true,
          modelSawTyped: true,
          transcriptTyped: true,
          transcriptRefs: true,
          status: [200, true],
          servedImage: [200, "image/png", "nosniff", true],
          servedNotes: [
            200,
            "text/plain; charset=utf-8",
            "# Garden\nnonce heron-55\n",
          ],
          noText: 404,
          anonymousAssetUrl: 401,
          forgedAsset: 404,
          expiredAsset: 400,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "serves a page the agent rendered inline in its sandbox",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-html-render-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-render"),
          threadId: ThreadId.make("t-e2e-render"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Render laptop");
        const base = brain.server.baseUrl;

        yield* withApi(brain, device.token, (api) => addThread(api, ids, root));
        yield* harnessIdle(brain, ids.threadId);

        Option.map(brain.faux, (handle) => {
          handle.setResponses([
            toolTurn([
              [
                HTML_RENDER_TOOL,
                {
                  html: "<h1>Rendered nonce kestrel-12</h1>",
                  title: "Kestrel",
                  height: 160,
                },
              ],
            ]),
            textTurn("Above is the page."),
          ]);
        });

        yield* postJson(
          `${base}/api/threads/${ids.threadId}/messages`,
          { text: "show me a page", requestId: "req-render-1" },
          bearer(device.token)
        );
        yield* harnessIdle(brain, ids.threadId);

        const history = yield* eventually(
          "the render to reach the history",
          send(`${base}/api/threads/${ids.threadId}/history`, {
            headers: bearer(device.token),
          }).pipe(Effect.map((reply) => JSON.stringify(reply.body))),
          (text) => text.includes('"htmlRender"')
        );
        const attachmentId =
          /"htmlRender":\{"attachmentId":"(?<id>att-[0-9a-f]+)"/u.exec(history)
            ?.groups?.id;

        expect(attachmentId).toBeDefined();

        const minted = yield* assetUrl(
          brain,
          device.token,
          attachmentId ?? "",
          "original"
        );
        const page = yield* fetchRaw(`${base}${minted.url}`);
        const html = new TextDecoder().decode(page.bytes);

        expect({
          status: page.status,
          type: page.headers.get("content-type"),
          disposition: page.headers.get("content-disposition"),
          policy: page.headers.get("content-security-policy"),
          shown: html.includes("Rendered nonce kestrel-12"),
          bootstrapped: html.includes('<style id="cairn-theme">'),
        }).toStrictEqual({
          status: 200,
          type: "text/html; charset=utf-8",
          disposition: "inline; filename*=UTF-8''Kestrel.html",
          policy: HTML_RENDER_POLICY,
          shown: true,
          bootstrapped: true,
        });
        expect(HTML_RENDER_POLICY).toContain(
          "sandbox allow-scripts allow-forms;"
        );
        expect(HTML_RENDER_POLICY).not.toContain("allow-same-origin");
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
