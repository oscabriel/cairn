import { AttachmentId } from "@cairn/domain/Ids";
import type { AttachmentRef } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Predicate, Redacted, Stream } from "effect";
import { HttpClient } from "effect/http";
import { Component, Query } from "effect/ui";
import { Canvas } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import { ComposerInbox } from "../src/domain/ComposerInbox.ts";
import { AttachmentPreviewPanelNoDeps } from "../src/features/thread/FilePreviewPanel.ts";
import {
  AddImageToChat,
  ADDED_NOTICE,
  AnnotationTarget,
  imageAdderWith,
  ImageAnnotationMessage,
  ImageAnnotationNoDeps,
  LoadAnnotationSource,
  Mark,
  strokeWidthOf,
} from "../src/features/thread/ImageAnnotation.ts";
import {
  PanelRequest,
  PanelTab,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import {
  PanelResize,
  PanelTabNavigation,
  SurfaceFocus,
  SidePanelEvents,
  SidePanelMessage,
  SidePanelNoDeps,
} from "../src/features/thread/SidePanel.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { AttachmentPreviewButtonNoDeps } from "../src/features/thread/TranscriptView.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import { DownloadAttachment } from "../src/queries/BrainCommands.ts";
import { BrainHttp, BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import {
  ATTACHMENT_TEXT_LIMIT,
  AttachmentPreviewQuery,
  FilePreview,
} from "../src/queries/FileQueries.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import { fakeHttpClient, jsonRoute, serverOf, urlOf } from "./FakeBrain.ts";
import type { FakeServer, SeenRequest } from "./FakeBrain.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const attachment = (
  id: string,
  name: string,
  kind: AttachmentRef["kind"],
  mimeType: string
): AttachmentRef => ({
  id: AttachmentId.make(id),
  name,
  mimeType,
  sizeBytes: 12_288,
  kind,
  sha256: "c".repeat(64),
});

const REPORT = attachment(
  "att-report",
  "soil-report.pdf",
  "pdf",
  "application/pdf"
);

const NOTES = attachment("att-notes", "beds.md", "text", "text/markdown");

const PLAN = attachment(
  "att-plan",
  "planting.docx",
  "docx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
);

const ARCHIVE = attachment(
  "att-archive",
  "seeds.zip",
  "file",
  "application/zip"
);

const nodesUnder = (node: Locator.Node): ReadonlyArray<Locator.Node> => [
  node,
  ...(node.children ?? []).flatMap(nodesUnder),
];

const propsOf = (root: Locator.Node, component: unknown) =>
  nodesUnder(root).flatMap((node) =>
    Predicate.hasProperty(node, "component") && node.component === component
      ? [node.props]
      : []
  );

const STARTED = 1_765_000_000_000;

const ITEMS: ReadonlyArray<TranscriptItem> = [
  {
    offset: 1,
    entryId: 1,
    kind: "cairn.user",
    role: "user",
    from: "user",
    content: [
      { role: "user", content: "Read the soil report", timestamp: STARTED },
    ],
    data: { attachments: [REPORT, ARCHIVE] },
    truncated: false,
  },
];

const threadProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  toolVisibility: "showAll",
  panel: "none",
  keyboardScope: "page",
  overlayActive: false,
  isProjectThread: false,
  projectRoot: Option.none(),
} as const;

const threadScene = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

  return s
    .loaded("detail", detailOf(threadRecord({})))
    .loaded("goal", NO_GOAL)
    .keepPending("sidebar")
    .loaded(
      "transcript",
      applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
        _tag: "Snapshot",
        window: {
          entriesOffset: 0,
          activeEntries: ITEMS.length,
          items: ITEMS,
        },
      })
    )
    .expectMount(ObserveList({ id: "transcript-thread-garden" }));
});

const chip = (id: string) =>
  Locator.and(
    Locator.attr("data-slot", "attachment-chip"),
    Locator.attr("data-previewable", id === REPORT.id ? "true" : "false")
  );

const button = (name: string) => HtmlLocator.role("button", { name });

describe("attachments on a sent message", () => {
  it.effect(
    "offers Preview beside Download on a PDF and only Download on a file the app cannot show",
    () =>
      Effect.gen(function* () {
        const s = yield* threadScene;

        s.expect(chip(REPORT.id)).toExist().expect(chip(ARCHIVE.id)).toExist();

        assert.deepStrictEqual(propsOf(s.root, AttachmentPreviewButtonNoDeps), [
          { threadId: THREAD, attachment: REPORT },
        ]);

        s.click(button("Download soil-report.pdf")).expectExact(
          DownloadAttachment
        );

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          attachmentId: REPORT.id,
        });

        s.resolve(DownloadAttachment, Component.noop)
          .click(button("Download seeds.zip, File · 12 KB"))
          .expectExact(DownloadAttachment);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          attachmentId: ARCHIVE.id,
        });

        s.resolve(DownloadAttachment, Component.noop);
      })
  );

  it.effect(
    "publishes an attachment tab to the thread's side panel when Preview is pressed",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AttachmentPreviewButtonNoDeps, {
          threadId: THREAD,
          attachment: REPORT,
        });

        s.click(button("Preview soil-report.pdf, PDF · 12 KB"))
          .expectExact(
            RequestPanel.make({
              threadId: THREAD,
              request: PanelRequest.Open({
                tab: PanelTab.Attachment({ attachment: REPORT }),
              }),
            })
          )
          .resolve(RequestPanel, Component.noop);
      })
  );

  it.effect(
    "opens the attachment tab in the side panel even when the thread has no folder, and Escape closes it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SidePanelNoDeps, {
          brainId: BRAIN_A,
          threadId: THREAD,
          root: Option.none(),
          initial: "none",
          terminal: true,
          changes: true,
          goal: true,
          keys: "page",
          escapeHeld: false,
          hasComposer: true,
        });

        s.subscription(
          `panel-requests:"${THREAD}"`,
          SidePanelMessage.GotRequest({
            request: PanelRequest.Open({
              tab: PanelTab.Attachment({ attachment: REPORT }),
            }),
          })
        )
          .emitted(
            SidePanelEvents.Changed({
              panel: "none",
              maximised: false,
              open: true,
              terminal: false,
            })
          )
          .expectMount(PanelResize())
          .expectMount(PanelTabNavigation())
          .expect(HtmlLocator.role("tab", { name: "soil-report.pdf" }))
          .toHaveAttribute("aria-selected", "true")
          .expect(Locator.attr("data-slot", "thread-panel"))
          .toHaveAttribute("data-panel", "attachment");

        assert.deepStrictEqual(propsOf(s.root, AttachmentPreviewPanelNoDeps), [
          { brainId: BRAIN_A, attachment: REPORT },
        ]);

        s.fireDocument("keydown", { key: "Escape" })
          .expectMount(SurfaceFocus())
          .expect(Locator.attr("data-slot", "thread-panel"))
          .toHaveAttribute("data-panel", "launcher");
      })
  );
});

describe("the attachment viewer", () => {
  it.effect(
    "renders a Markdown attachment, shows its source, and downloads it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AttachmentPreviewPanelNoDeps, {
          brainId: BRAIN_A,
          attachment: NOTES,
        });

        s.expect(Locator.attr("data-slot", "file-preview-notice"))
          .toHaveText("Opening the attachment")
          .loaded(
            "preview",
            FilePreview.Text({
              kind: "markdown",
              path: NOTES.name,
              sizeBytes: NOTES.sizeBytes,
              truncated: false,
              content: "# North bed\n\nSow **beans** in May.",
              url: Option.none(),
            })
          )
          .expect(HtmlLocator.role("heading", { name: "North bed" }))
          .toExist()
          .expect(Locator.attr("data-slot", "attachment-meta"))
          .toHaveText("Text · 12 KB")
          .click(button("Show source"))
          .expect(Locator.attr("data-slot", "file-source"))
          .toExist()
          .click(button("Download beds.md"))
          .expectExact(DownloadAttachment);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          attachmentId: NOTES.id,
        });

        s.fail(
          DownloadAttachment,
          new BrainRequestFailed({
            operation: "mintAssetUrl",
            reason: "refused",
            status: Option.some(404),
            code: Option.some("not_found"),
            detail: Option.none(),
          })
        )
          .expect(Locator.attr("data-slot", "attachment-failure"))
          .toHaveText(/^The attachment did not download\. /u);
      })
  );

  it.effect("shows a PDF attachment in a frame with a new-tab link", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AttachmentPreviewPanelNoDeps, {
        brainId: BRAIN_A,
        attachment: REPORT,
      });

      s.loaded(
        "preview",
        FilePreview.Media({
          kind: "pdf",
          path: REPORT.name,
          sizeBytes: REPORT.sizeBytes,
          mimeType: REPORT.mimeType,
          url: "https://attic.example/api/assets/signed-report",
        })
      )
        .expect(Locator.attr("data-slot", "file-frame"))
        .toHaveAttribute(
          "src",
          "https://attic.example/api/assets/signed-report"
        )
        .expect(HtmlLocator.role("link", { name: "New tab" }))
        .toHaveAttribute(
          "href",
          "https://attic.example/api/assets/signed-report"
        );
    })
  );
});

const MINTED = "/api/assets/signed-attachment";

const accessTo = (server: FakeServer) =>
  Layer.succeed(
    BrainAccess,
    BrainAccess.of({
      targetOf: () =>
        Effect.succeed({
          baseUrl: urlOf(`https://${server.host}`),
          token: Option.some(Redacted.make(server.token)),
        }),
      report: () => Effect.void,
    })
  );

const httpTo = (server: FakeServer, seen: Array<SeenRequest>) =>
  BrainHttp.layerNoDeps.pipe(
    Layer.provide(
      Layer.succeed(HttpClient.HttpClient, fakeHttpClient([server], seen))
    )
  );

const attachmentBrain = (
  body: string | ReadableStream<Uint8Array>,
  type: string
) => {
  const server = serverOf("attic.example", "Attic", "attic-token");

  server.routes.push(
    jsonRoute(server, "POST", "/api/assets/url", () => ({
      url: MINTED,
      expiresAt: 1_900_000_000_000,
    })),
    (request) =>
      request.method === "GET" && request.path === MINTED
        ? Option.some(
            new Response(body, {
              status: 200,
              headers: { "content-type": type },
            })
          )
        : Option.none()
  );

  return server;
};

const previewOf = (server: FakeServer, ref: AttachmentRef) => {
  const seen: Array<SeenRequest> = [];

  return AttachmentPreviewQuery.get({ brainId: BRAIN_A, attachment: ref }).pipe(
    Effect.map((preview) => ({ preview, seen })),
    Effect.provide(
      Layer.mergeAll(
        AttachmentPreviewQuery.layer.pipe(
          Layer.provide(Layer.merge(accessTo(server), httpTo(server, seen)))
        ),
        Query.layer()
      )
    )
  );
};

const mintedVariants = (seen: ReadonlyArray<SeenRequest>) =>
  seen.flatMap((request) =>
    request.path === "/api/assets/url"
      ? Option.toArray(
          Option.map(request.body, (body) =>
            body.includes('"variant":"text"') ? "text" : "original"
          )
        )
      : []
  );

describe("reading an attachment for the viewer", () => {
  it.effect("reads a Markdown attachment's text through its signed URL", () =>
    Effect.gen(function* () {
      const { preview, seen } = yield* previewOf(
        attachmentBrain("# North bed", "text/plain; charset=utf-8"),
        NOTES
      );

      assert.deepStrictEqual(
        preview,
        FilePreview.Text({
          kind: "markdown",
          path: "beds.md",
          sizeBytes: NOTES.sizeBytes,
          truncated: false,
          content: "# North bed",
          url: Option.none(),
        })
      );
      assert.deepStrictEqual(mintedVariants(seen), ["original"]);
    })
  );

  it.effect("reads a Word document as its extracted text", () =>
    Effect.gen(function* () {
      const { preview, seen } = yield* previewOf(
        attachmentBrain("Sow beans in May.", "text/plain; charset=utf-8"),
        PLAN
      );

      assert.strictEqual(preview._tag, "Text");
      assert.deepStrictEqual(
        preview._tag === "Text" ? [preview.kind, preview.content] : [],
        ["text", "Sow beans in May."]
      );
      assert.deepStrictEqual(mintedVariants(seen), ["text"]);
    })
  );

  it.effect(
    "reads only the first mebibyte of a long text and cuts it between characters",
    () =>
      Effect.gen(function* () {
        const encoder = new TextEncoder();
        const wide = encoder.encode("é".repeat(32 * 1024));
        const pulled = { bytes: 0 };
        const body = new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              if (pulled.bytes >= 4 * ATTACHMENT_TEXT_LIMIT) {
                controller.close();

                return;
              }

              const chunk = pulled.bytes === 0 ? encoder.encode("a") : wide;

              pulled.bytes += chunk.length;
              controller.enqueue(chunk);
            },
          },
          { highWaterMark: 0 }
        );
        const { preview } = yield* previewOf(
          attachmentBrain(body, "text/plain; charset=utf-8"),
          NOTES
        );
        const content = preview._tag === "Text" ? preview.content : "";

        assert.deepStrictEqual(
          {
            truncated: preview._tag === "Text" && preview.truncated,
            length: content.length,
            replaced: content.includes("\uFFFD"),
            last: content.at(-1),
          },
          {
            truncated: true,
            length: 1 + Math.floor((ATTACHMENT_TEXT_LIMIT - 1) / 2),
            replaced: false,
            last: "é",
          }
        );
        assert.isBelow(pulled.bytes, 2 * ATTACHMENT_TEXT_LIMIT);
      })
  );

  it.effect("frames a PDF by its signed URL without reading it", () =>
    Effect.gen(function* () {
      const { preview, seen } = yield* previewOf(
        attachmentBrain("%PDF", "application/pdf"),
        REPORT
      );

      assert.deepStrictEqual(
        preview,
        FilePreview.Media({
          kind: "pdf",
          path: "soil-report.pdf",
          sizeBytes: REPORT.sizeBytes,
          mimeType: "application/pdf",
          url: `https://attic.example${MINTED}`,
        })
      );
      assert.isFalse(seen.some((request) => request.path === MINTED));
    })
  );
});

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const TRANSCRIPT_IMAGE = AnnotationTarget.Transcript({ entryId: 4, index: 0 });

const annotationProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  target: TRANSCRIPT_IMAGE,
  name: "Image 1",
  canAddToChat: true,
};

const addArgs = {
  brainId: BRAIN_A,
  threadId: THREAD,
  target: TRANSCRIPT_IMAGE,
  name: "Image 1",
};

const SOURCE = { url: "blob:north-bed", width: 800, height: 600 };

const sourceArgs = {
  brainId: BRAIN_A,
  threadId: THREAD,
  target: TRANSCRIPT_IMAGE,
};

describe("drawing on an image in the viewer", () => {
  it.effect(
    "asks to add the original image to the chat when nothing is drawn",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ImageAnnotationNoDeps, annotationProps);

        s.click(button("Add image to chat")).expectExact(AddImageToChat);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          ...addArgs,
          marks: [],
        });

        s.expect(button("Add image to chat"))
          .toHaveAttribute("disabled")
          .resolve(AddImageToChat, Component.noop)
          .expect(Locator.attr("data-slot", "annotation-notice"))
          .toHaveText(ADDED_NOTICE);
      })
  );

  it.effect("does not offer Add to chat on a thread with no composer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ImageAnnotationNoDeps, {
        ...annotationProps,
        canAddToChat: false,
      });

      s.expect(button("Draw on image"))
        .toExist()
        .expect(button("Add image to chat"))
        .toBeAbsent();
    })
  );

  it.effect(
    "keeps pen strokes and a text label in the model, undoes them one at a time, and adds the drawing to the chat",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(ImageAnnotationNoDeps, annotationProps);

        story
          .send(ImageAnnotationMessage.ClickedDraw())
          .send(ImageAnnotationMessage.LoadedSource({ source: SOURCE }))
          .send(ImageAnnotationMessage.Pressed({ x: 10, y: 20 }))
          .send(ImageAnnotationMessage.Moved({ x: 30, y: 40 }))
          .send(ImageAnnotationMessage.Released({ x: 50, y: 60 }));

        const stroke = Mark.Stroke({
          colour: "red",
          width: strokeWidthOf(SOURCE),
          points: [
            { x: 10, y: 20 },
            { x: 30, y: 40 },
            { x: 50, y: 60 },
          ],
        });

        assert.deepStrictEqual(story.model.marks, [stroke]);

        story
          .send(ImageAnnotationMessage.PickedColour({ colour: "blue" }))
          .send(ImageAnnotationMessage.PickedTool({ tool: "text" }))
          .send(ImageAnnotationMessage.Pressed({ x: 100, y: 120 }))
          .send(ImageAnnotationMessage.TypedLabel({ text: "Too shady" }))
          .send(ImageAnnotationMessage.CommittedLabel());

        assert.strictEqual(story.model.marks.length, 2);
        assert.deepStrictEqual(story.model.marks[1]?._tag, "Label");

        story.send(ImageAnnotationMessage.ClickedUndo());

        assert.deepStrictEqual(story.model.marks, [stroke]);

        story.send(ImageAnnotationMessage.ClickedUndo());

        assert.deepStrictEqual(story.model.marks, []);

        story
          .send(ImageAnnotationMessage.PickedTool({ tool: "pen" }))
          .send(ImageAnnotationMessage.Pressed({ x: 5, y: 5 }))
          .send(ImageAnnotationMessage.Released({ x: 6, y: 6 }))
          .send(ImageAnnotationMessage.ClickedAdd())
          .expectExact(AddImageToChat);

        assert.deepStrictEqual(story.pending[0]?.command.args, {
          ...addArgs,
          marks: [
            Mark.Stroke({
              colour: "blue",
              width: strokeWidthOf(SOURCE),
              points: [
                { x: 5, y: 5 },
                { x: 6, y: 6 },
              ],
            }),
          ],
        });

        story.resolve(AddImageToChat, Component.noop);

        assert.isFalse(story.model.drawing);
        assert.deepStrictEqual(story.model.marks, []);
      })
  );

  it.effect(
    "loads the image under the drawing surface and paints strokes as the pointer moves",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ImageAnnotationNoDeps, annotationProps);

        s.click(button("Draw on image"))
          .expectMount(LoadAnnotationSource(sourceArgs))
          .expect(HtmlLocator.role("status"))
          .toHaveText("Opening the image")
          .mounted(LoadAnnotationSource, { _tag: "Loaded", source: SOURCE })
          .expect(HtmlLocator.role("img", { name: "Drawing surface" }))
          .toHaveAttribute("width", "800")
          .mounted(Canvas.Paint, {
            event: "pointerdown",
            button: 0,
            x: 40,
            y: 40,
            shift: false,
            ctrl: false,
            alt: false,
            meta: false,
            pointerId: 1,
            pointerType: "pen",
          })
          .mounted(Canvas.Paint, {
            event: "pointerup",
            button: 0,
            x: 80,
            y: 90,
            shift: false,
            ctrl: false,
            alt: false,
            meta: false,
            pointerId: 1,
            pointerType: "pen",
          })
          .expect(button("Undo"))
          .toHaveAttribute("disabled", false)
          .click(button("Undo"))
          .expect(button("Undo"))
          .toHaveAttribute("disabled")
          .click(button("Stop drawing"))
          .expect(HtmlLocator.role("img", { name: "Drawing surface" }))
          .toBeAbsent();
      })
  );

  it.effect(
    "fetches a transcript image and hands it to the thread's composer as one file",
    () =>
      Effect.gen(function* () {
        const server = serverOf("attic.example", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];

        server.routes.push((request) =>
          request.method === "GET" &&
          request.path === `/api/threads/${THREAD}/entries/4/images/0`
            ? Option.some(
                new Response(PNG_BYTES, {
                  status: 200,
                  headers: { "content-type": "image/png" },
                })
              )
            : Option.none()
        );

        const inserted = yield* Effect.gen(function* () {
          const inbox = yield* ComposerInbox;

          const add = imageAdderWith(
            yield* BrainAccess,
            yield* BrainHttp,
            inbox
          );

          yield* add({ ...addArgs, marks: [] });

          return yield* Stream.runHead(inbox.inserts(THREAD));
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              accessTo(server),
              httpTo(server, seen),
              ComposerInbox.layer
            )
          )
        );

        assert.isTrue(Option.isSome(inserted));

        const insert = Option.getOrThrow(inserted);
        const [file] = insert.files;

        assert.strictEqual(insert.files.length, 1);
        assert.strictEqual(file?.name, "Image 1.png");
        assert.strictEqual(file?.type, "image/png");
        assert.strictEqual(file?.size, PNG_BYTES.length);
        assert.strictEqual(insert.text, "");
      })
  );

  it.effect(
    "adds an image the page already holds as a data URL without asking the brain",
    () =>
      Effect.gen(function* () {
        const server = serverOf("attic.example", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const encoded = btoa(String.fromCodePoint(...PNG_BYTES));

        const inserted = yield* Effect.gen(function* () {
          const inbox = yield* ComposerInbox;
          const add = imageAdderWith(
            yield* BrainAccess,
            yield* BrainHttp,
            inbox
          );

          yield* add({
            ...addArgs,
            target: AnnotationTarget.Remote({
              url: `data:image/png;base64,${encoded}`,
            }),
            marks: [],
          });

          return yield* Stream.runHead(inbox.inserts(THREAD));
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              accessTo(server),
              httpTo(server, seen),
              ComposerInbox.layer
            )
          )
        );

        const [file] = Option.getOrThrow(inserted).files;

        assert.strictEqual(file?.type, "image/png");
        assert.strictEqual(file?.size, PNG_BYTES.length);
        assert.deepStrictEqual(seen, []);
      })
  );

  it.effect("fetches an image the brain serves under its own address", () =>
    Effect.gen(function* () {
      const server = serverOf("attic.example", "Attic", "attic-token");
      const seen: Array<SeenRequest> = [];

      server.routes.push((request) =>
        request.method === "GET" && request.path === "/api/files/beds.png"
          ? Option.some(
              new Response(PNG_BYTES, {
                status: 200,
                headers: { "content-type": "image/png" },
              })
            )
          : Option.none()
      );

      const inserted = yield* Effect.gen(function* () {
        const inbox = yield* ComposerInbox;
        const add = imageAdderWith(yield* BrainAccess, yield* BrainHttp, inbox);

        yield* add({
          ...addArgs,
          target: AnnotationTarget.Remote({
            url: "https://attic.example/api/files/beds.png?sig=1",
          }),
          marks: [],
        });

        return yield* Stream.runHead(inbox.inserts(THREAD));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            accessTo(server),
            httpTo(server, seen),
            ComposerInbox.layer
          )
        )
      );

      const [file] = Option.getOrThrow(inserted).files;

      assert.strictEqual(file?.size, PNG_BYTES.length);
      assert.deepStrictEqual(
        seen.map((request) => `${request.path}${request.search}`),
        ["/api/files/beds.png?sig=1"]
      );
    })
  );

  it.effect(
    "refuses an image the brain does not serve instead of fetching it",
    () =>
      Effect.gen(function* () {
        const server = serverOf("attic.example", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];

        const elsewhere = [
          "https://elsewhere.example/beds.png",
          "https://attic.example.evil.example/beds.png",
          "https://attic.example@evil.example/beds.png",
          "http://attic.example/beds.png",
          "https://attic.example:8443/beds.png",
          "not a url",
        ];

        const failures = yield* Effect.gen(function* () {
          const add = imageAdderWith(
            yield* BrainAccess,
            yield* BrainHttp,
            yield* ComposerInbox
          );

          return yield* Effect.forEach(elsewhere, (url) =>
            add({
              ...addArgs,
              target: AnnotationTarget.Remote({ url }),
              marks: [],
            }).pipe(
              Effect.as(Option.none<string>()),
              Effect.catchTag("ImageNotAdded", (refused) =>
                Effect.succeedSome(refused.reason)
              )
            )
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              accessTo(server),
              httpTo(server, seen),
              ComposerInbox.layer
            )
          )
        );

        assert.deepStrictEqual(
          failures,
          elsewhere.map(() => Option.some("elsewhere"))
        );
        assert.deepStrictEqual(seen, []);
      })
  );
});
