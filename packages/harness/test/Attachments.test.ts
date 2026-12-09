import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AttachmentId } from "@cairn/domain/Ids";
import { NOTHING_PREPARED } from "@cairn/domain/Types";
import type { PreparedAttachment } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect, Layer, Option, Stream } from "effect";

import { AttachmentIntake } from "../src/attachments/AttachmentIntake.ts";
import { AttachmentStage } from "../src/attachments/AttachmentStage.ts";
import {
  AttachmentStore,
  PARTS_DIRECTORY,
} from "../src/attachments/AttachmentStore.ts";
import { ImagePrepare } from "../src/attachments/ImagePrepare.ts";
import {
  MAX_INLINE_CHARS_PER_ATTACHMENT,
  MAX_INLINE_CHARS_PER_TURN,
  PARTIAL_TTL_MILLIS,
} from "../src/attachments/Limits.ts";
import {
  DOCX_MIME_TYPE,
  OCTET_STREAM,
  sniff,
} from "../src/attachments/Sniff.ts";
import { TextExtract } from "../src/attachments/TextExtract.ts";
import {
  HEIC_HEADER,
  imageSize,
  makeDocx,
  makeDocxBomb,
  makePdf,
  makePng,
  makeZip,
  PNG_1X1,
} from "./AttachmentsKit.ts";
import { tempDir } from "./PiTestKit.ts";

const encoder = new TextEncoder();

const attachmentsLayer = (directory: string) => {
  const store = AttachmentStore.layerAt(directory).pipe(
    Layer.provide(NodeServices.layer)
  );
  const stage = AttachmentStage.layerNoDeps.pipe(Layer.provideMerge(store));

  return AttachmentIntake.layerNoDeps.pipe(
    Layer.provideMerge(stage),
    Layer.provide(Layer.mergeAll(ImagePrepare.layer, TextExtract.layer))
  );
};

const withAttachments = <A, E>(
  body: (
    directory: string
  ) => Effect.Effect<A, E, AttachmentIntake | AttachmentStage | AttachmentStore>
) =>
  Effect.gen(function* () {
    const directory = path.join(yield* tempDir, "attachments");

    return yield* body(directory).pipe(
      Effect.provide(attachmentsLayer(directory))
    );
  }).pipe(Effect.scoped);

let sequence = 0;

const nextId = () => {
  sequence += 1;

  return AttachmentId.make(`att-test-${String(sequence)}`);
};

const ingest = (name: string, mimeType: string, bytes: Uint8Array) =>
  AttachmentIntake.use((intake) =>
    intake.ingest(
      { attachmentId: nextId(), name, mimeType, sizeBytes: bytes.length },
      Stream.make(bytes)
    )
  );

const textOf = (blocks: ReadonlyArray<{ readonly type: string }>) =>
  blocks
    .flatMap((block) =>
      "text" in block && typeof block.text === "string" ? [block.text] : []
    )
    .join("\n");

const stageOf = (attachments: ReadonlyArray<PreparedAttachment>) =>
  AttachmentStage.use((stage) => stage.build(attachments));

describe("sniffing", () => {
  it("names a file by its bytes, not its claim", () => {
    assert.deepStrictEqual(sniff(PNG_1X1, "application/octet-stream"), {
      kind: "image",
      mimeType: "image/png",
    });
    assert.strictEqual(sniff(makePdf([[]]), "text/plain").kind, "pdf");
    assert.deepStrictEqual(sniff(makeDocx(["hi"]), OCTET_STREAM), {
      kind: "docx",
      mimeType: DOCX_MIME_TYPE,
    });
    assert.deepStrictEqual(
      sniff(encoder.encode("# notes\nplain words"), "application/x-whatever"),
      { kind: "text", mimeType: "text/plain" }
    );
    assert.strictEqual(sniff(HEIC_HEADER, "image/jpeg").kind, "heic");
  });

  it("keeps other files as files, never as html", () => {
    const binary = new Uint8Array([0, 1, 2, 3, 0, 255, 254]);

    assert.deepStrictEqual(sniff(binary, "text/html"), {
      kind: "file",
      mimeType: OCTET_STREAM,
    });
    assert.deepStrictEqual(sniff(binary, "application/x-sqlite3; q=1"), {
      kind: "file",
      mimeType: "application/x-sqlite3",
    });
    assert.strictEqual(
      sniff(makeZip([{ name: "a.txt", data: encoder.encode("a") }]), "").kind,
      "file"
    );
  });
});

describe("attachment intake", () => {
  it.live(
    "fits a large image within the long edge and keeps the original",
    () =>
      withAttachments(() =>
        Effect.gen(function* () {
          const original = makePng(2400, 600);
          const prepared = yield* ingest("wide.png", "image/png", original);
          const store = yield* AttachmentStore;

          assert.strictEqual(prepared.ref.kind, "image");
          assert.strictEqual(prepared.ref.mimeType, "image/png");
          assert.isTrue(Option.isSome(prepared.preparation.preparedMimeType));

          const fitted = yield* store.read(prepared.ref.id, "prepared");
          const kept = yield* store.read(prepared.ref.id, "original");

          assert.isTrue(Option.isSome(fitted) && Option.isSome(kept));

          if (Option.isSome(fitted) && Option.isSome(kept)) {
            const size = imageSize(fitted.value);

            assert.isAtMost(Math.max(size.width, size.height), 1568);
            assert.isAbove(size.width, 0);
            assert.deepStrictEqual(kept.value, original);
          }
        })
      )
  );

  it.live("extracts a PDF's text into its own variant", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const prepared = yield* ingest(
          "report.pdf",
          "application/pdf",
          makePdf([
            [{ x: 72, y: 700, text: "first page alpha" }],
            [{ x: 72, y: 700, text: "second page bravo" }],
          ])
        );
        const store = yield* AttachmentStore;
        const text = yield* store.read(prepared.ref.id, "text");

        assert.strictEqual(prepared.ref.kind, "pdf");
        assert.deepStrictEqual(prepared.preparation.pages, Option.some(2));
        assert.isTrue(Option.isSome(text));
        assert.include(
          new TextDecoder().decode(Option.getOrThrow(text)),
          "second page bravo"
        );
      })
    )
  );

  it.live("keeps a DOCX it cannot read as a DOCX with nothing prepared", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const prepared = yield* ingest(
          "bomb.docx",
          DOCX_MIME_TYPE,
          makeDocxBomb(60 * 1024 * 1024)
        );

        assert.strictEqual(prepared.ref.kind, "docx");
        assert.deepStrictEqual(prepared.preparation, NOTHING_PREPARED);
      })
    )
  );

  it.live("refuses a HEIC photo and keeps none of it", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          ingest("IMG_0001.HEIC", "image/heic", HEIC_HEADER)
        );
        const store = yield* AttachmentStore;

        assert.strictEqual(failure._tag, "UploadRejected");
        assert.isFalse(
          yield* store.has(
            AttachmentId.make(`att-test-${String(sequence)}`),
            "original"
          )
        );
      })
    )
  );

  it.live("takes any other file as a path-only file", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const prepared = yield* ingest(
          "data.sqlite",
          "application/x-sqlite3",
          new Uint8Array([0x53, 0x51, 0, 0, 1, 2, 3])
        );

        assert.strictEqual(prepared.ref.kind, "file");
        assert.strictEqual(prepared.ref.mimeType, "application/x-sqlite3");
      })
    )
  );
});

describe("attachment store", () => {
  it.live("refuses a body shorter or longer than it was promised", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const store = yield* AttachmentStore;
        const short = yield* Effect.flip(
          store.receive(nextId(), 10, Stream.make(new Uint8Array(4)))
        );
        const long = yield* Effect.flip(
          store.receive(nextId(), 4, Stream.make(new Uint8Array(10)))
        );

        assert.strictEqual(short._tag, "UploadBodyMismatch");
        assert.strictEqual(long._tag, "UploadBodyMismatch");

        if (
          short._tag === "UploadBodyMismatch" &&
          long._tag === "UploadBodyMismatch"
        ) {
          assert.strictEqual(short.reason, "short");
          assert.strictEqual(long.reason, "long");
        }
      })
    )
  );

  it.live("takes one body per attachment and hashes it", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const store = yield* AttachmentStore;
        const id = nextId();
        const bytes = encoder.encode("hello");
        const received = yield* store.receive(id, 5, Stream.make(bytes));
        const replay = yield* Effect.flip(
          store.receive(id, 5, Stream.make(bytes))
        );

        assert.strictEqual(
          received.sha256,
          "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        assert.strictEqual(replay._tag, "UploadAlreadyReceived");
        assert.strictEqual(
          readFileSync(store.pathOf(id, "original"), "utf-8"),
          "hello"
        );
      })
    )
  );

  it.live("sweeps partial uploads older than their limit", () =>
    withAttachments((directory) =>
      Effect.gen(function* () {
        const store = yield* AttachmentStore;
        const stale = path.join(directory, PARTS_DIRECTORY, "stale.part");
        const fresh = path.join(directory, PARTS_DIRECTORY, "fresh.part");
        const now = yield* Clock.currentTimeMillis;
        const old = (now - PARTIAL_TTL_MILLIS - 60_000) / 1000;

        writeFileSync(stale, "x");
        writeFileSync(fresh, "y");
        utimesSync(stale, old, old);

        assert.strictEqual(yield* store.sweepPartials(now), 1);
        assert.isFalse(existsSync(stale));
        assert.isTrue(existsSync(fresh));
      })
    )
  );
});

describe("attachment stage", () => {
  it.live("sends a prepared image as image content with its path", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const prepared = yield* ingest("dot.png", "image/png", PNG_1X1);
        const store = yield* AttachmentStore;
        const blocks = yield* stageOf([prepared]);
        const [image] = blocks;

        assert.strictEqual(image?.type, "image");
        assert.include(
          textOf(blocks),
          `is saved at: ${store.pathOf(prepared.ref.id, "original")}`
        );
      })
    )
  );

  it.live("inlines text within each attachment's share and the turn's", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const long = "a".repeat(MAX_INLINE_CHARS_PER_ATTACHMENT + 500);
        const files = yield* Effect.forEach([1, 2, 3, 4], (index) =>
          ingest(
            `part-${String(index)}.txt`,
            "text/plain",
            encoder.encode(long)
          )
        );
        const blocks = yield* stageOf(files);
        const texts = blocks.map((block) =>
          block.type === "text" ? block.text : ""
        );

        assert.strictEqual(blocks.length, 4);
        assert.include(texts[0] ?? "", '<attachment name="part-1.txt"');
        assert.include(texts[0] ?? "", "[Truncated after 40,000 of 40,500");
        assert.include(texts[3] ?? "", "[Not shown inline");
        assert.strictEqual(
          MAX_INLINE_CHARS_PER_TURN,
          3 * MAX_INLINE_CHARS_PER_ATTACHMENT
        );
      })
    )
  );

  it.live(
    "frames a document's extracted text and says when there is none",
    () =>
      withAttachments(() =>
        Effect.gen(function* () {
          const doc = yield* ingest(
            "notes.docx",
            DOCX_MIME_TYPE,
            makeDocx(["Quarterly notes", "nonce kestrel-417"])
          );
          const scan = yield* ingest(
            "scan.pdf",
            "application/pdf",
            makePdf([[]])
          );
          const text = textOf(yield* stageOf([doc, scan]));

          assert.include(text, "nonce kestrel-417");
          assert.include(text, "no text layer");
        })
      )
  );

  it.live("names a file by its path and asks for a tool", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const file = yield* ingest(
          "trace.bin",
          OCTET_STREAM,
          new Uint8Array([0, 0, 7, 9])
        );
        const store = yield* AttachmentStore;
        const text = textOf(yield* stageOf([file]));

        assert.include(text, store.pathOf(file.ref.id, "original"));
        assert.include(text, "open it with a tool");
      })
    )
  );

  it.live("says so when an attachment's file is gone", () =>
    withAttachments(() =>
      Effect.gen(function* () {
        const file = yield* ingest(
          "gone.txt",
          "text/plain",
          encoder.encode("x")
        );

        yield* AttachmentStore.use((store) => store.remove(file.ref.id));

        assert.include(
          textOf(yield* stageOf([file])),
          "could not read this attachment"
        );
      })
    )
  );
});
