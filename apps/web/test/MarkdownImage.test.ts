import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import {
  chatMarkdown,
  folderImagePath,
} from "../src/features/thread/ChatMarkdown.ts";
import { FileTarget } from "../src/features/thread/FileLinks.ts";
import {
  FilePreviewEvents,
  FilePreviewPanelNoDeps,
} from "../src/features/thread/FilePreviewPanel.ts";
import { ImageAnnotationNoDeps } from "../src/features/thread/ImageAnnotation.ts";
import { LightboxGestures } from "../src/features/thread/ImageLightbox.ts";
import {
  folderImageView,
  MarkdownImageEvents,
  MarkdownImageNoDeps,
} from "../src/features/thread/MarkdownImage.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { BrainAccess, BrainUnavailable } from "../src/queries/BrainAccess.ts";
import { BrainHttp } from "../src/queries/BrainHttp.ts";
import { FilePreview, FilePreviewQuery } from "../src/queries/FileQueries.ts";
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

const ROOT = "/home/gardener/garden";

const CHART = "out/chart.png";

const MINTED = "/api/assets/signed-chart";

const REMINTED = "https://attic.example/api/assets/signed-chart-again";

const mintedAgain = FilePreview.Media({
  kind: "image",
  path: CHART,
  sizeBytes: 2048,
  mimeType: "image/png",
  url: REMINTED,
});

const imageProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  path: CHART,
  alt: "Bed yields",
};

const gardenBrain = () => {
  const server = serverOf("attic.example", "Attic", "attic-token");

  server.routes.push(
    jsonRoute(server, "GET", `/api/threads/${THREAD}/files/read`, () => ({
      kind: "image",
      path: CHART,
      sizeBytes: 2048,
      mimeType: "image/png",
    })),
    jsonRoute(server, "POST", "/api/assets/url", () => ({
      url: MINTED,
      expiresAt: 1_900_000_000_000,
    }))
  );

  return server;
};

const emptyBrain = () => serverOf("attic.example", "Attic", "attic-token");

const previewOf = (server: FakeServer, path: string) => {
  const seen: Array<SeenRequest> = [];
  const access = Layer.succeed(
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
  const http = BrainHttp.layerNoDeps.pipe(
    Layer.provide(
      Layer.succeed(HttpClient.HttpClient, fakeHttpClient([server], seen))
    )
  );

  return FilePreviewQuery.get({
    brainId: BRAIN_A,
    threadId: THREAD,
    path,
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        FilePreviewQuery.layer.pipe(Layer.provide(Layer.merge(access, http))),
        Query.layer()
      )
    )
  );
};

const HostMessage = UiSchema.TaggedEnum({
  Ignored: {},
  OpenedImage: { url: Schema.String, alt: Schema.String },
  OpenedFile: { target: FileTarget },
});

type HostMessage = typeof HostMessage.Type;

const ReplyHost = Html.component({
  name: "ReplyHost",
  props: Schema.Struct({ text: Schema.String }),
  model: Schema.Struct({ opened: Schema.Option(Schema.String) }),
  message: HostMessage,
}).make({
  init: () => ({ opened: Option.none() }),
  update: {
    Ignored: ($) => $.model,
    OpenedImage: ($, { url }) => $.evolve({ opened: Option.some(url) }),
    OpenedFile: ($) => $.model,
  },
  view: (h, model) =>
    h.div.children(
      chatMarkdown(
        h,
        h.props.text,
        {
          scope: "entry:9",
          copied: Option.none(),
          wrapped: new Set<string>(),
          onCopy: () => HostMessage.Ignored(),
          onToggleWrap: () => HostMessage.Ignored(),
          onOpenImage: (url, alt) => HostMessage.OpenedImage({ url, alt }),
          files: Option.some({
            folder: { root: ROOT, baseDir: "" },
            onOpen: (target: FileTarget) => HostMessage.OpenedFile({ target }),
            onDownload: Option.none(),
          }),
          elsewhere: Option.none(),
          folderImage: Option.some(
            folderImageView<HostMessage>(
              { brainId: BRAIN_A, threadId: THREAD },
              (url, alt) => HostMessage.OpenedImage({ url, alt })
            )
          ),
          threads: Option.none(),
          runInTerminal: Option.none(),
        },
        false
      ),
      Option.isSome(model.opened) && h.output.children(model.opened.value)
    ),
});

const shown = Locator.attr("data-slot", "markdown-image");

const STARTED = 1_765_000_000_000;

const chartItems: ReadonlyArray<TranscriptItem> = [
  {
    offset: 1,
    entryId: 1,
    kind: "cairn.user",
    role: "user",
    from: "user",
    content: [
      {
        role: "user",
        content: "Chart the beds like ![Old chart](out/old.png)",
        timestamp: STARTED,
      },
    ],
    data: null,
    truncated: false,
  },
  {
    offset: 2,
    entryId: 2,
    kind: "message",
    role: "assistant",
    from: null,
    content: [
      {
        role: "assistant",
        stopReason: "stop",
        timestamp: STARTED + 1000,
        content: [
          { type: "text", text: `The yields:\n\n![Bed yields](${CHART})` },
        ],
      },
    ],
    data: null,
    truncated: false,
  },
];

const chartTranscript = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: chartItems.length,
      items: chartItems,
    },
  }
);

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
  projectRoot: Option.some(ROOT),
} as const;

describe("images a reply names in the thread's folder", () => {
  it("reads an image path inside the folder and drops one that leaves it", () => {
    const folder = { root: ROOT, baseDir: "" };

    expect(folderImagePath(`./${CHART}`, folder)).toStrictEqual(
      Option.some(CHART)
    );
    expect(folderImagePath(`${ROOT}/${CHART}`, folder)).toStrictEqual(
      Option.some(CHART)
    );
    expect(folderImagePath("../../shed/saw.png", folder)).toStrictEqual(
      Option.none()
    );
    expect(
      folderImagePath("https://plots.example/a.png", folder)
    ).toStrictEqual(Option.none());
    expect(folderImagePath("out/", folder)).toStrictEqual(Option.none());
  });

  it.effect(
    "shows an image at out/chart.png from the URL the brain minted",
    () =>
      Effect.gen(function* () {
        const preview = yield* previewOf(gardenBrain(), CHART);
        const s = yield* HtmlScene.make(MarkdownImageNoDeps, imageProps);

        s.expect(shown)
          .toHaveAttribute("data-state", "loading")
          .loaded("preview", preview)
          .expect(HtmlLocator.role("img", { name: "Bed yields" }))
          .toHaveAttribute("src", `https://attic.example${MINTED}`)
          .fire(Locator.tag("img"), "load")
          .expect(shown)
          .toHaveAttribute("data-state", "loaded")
          .click(HtmlLocator.role("button", { name: "Open image: Bed yields" }))
          .emitted(
            MarkdownImageEvents.Opened({
              url: `https://attic.example${MINTED}`,
              alt: "Bed yields",
            })
          );
      })
  );

  it.effect("says a missing file is unavailable", () =>
    Effect.gen(function* () {
      const missing = yield* Effect.flip(previewOf(emptyBrain(), CHART));
      const s = yield* HtmlScene.make(MarkdownImageNoDeps, imageProps);

      s.loadFailed("preview", missing)
        .expect(shown)
        .toHaveAttribute("data-state", "unavailable")
        .expect(shown)
        .toHaveText("Image unavailable · Bed yields · nothing is at this path")
        .expect(Locator.tag("img"))
        .toBeAbsent();
    })
  );

  it.effect("says so when the image does not load or is not an image", () =>
    Effect.gen(function* () {
      const preview = yield* previewOf(gardenBrain(), CHART);
      const s = yield* HtmlScene.make(MarkdownImageNoDeps, imageProps);

      s.loaded("preview", preview)
        .fire(Locator.tag("img"), "error")
        .expect(shown)
        .toHaveText("Image unavailable · Bed yields · it could not be loaded")
        .loaded(
          "preview",
          FilePreview.Text({
            kind: "markdown",
            path: CHART,
            sizeBytes: 4,
            truncated: false,
            content: "# no",
            url: Option.none(),
          })
        )
        .expect(shown)
        .toHaveText("Image unavailable · Bed yields · not an image");
    })
  );

  it.effect(
    "keeps a loaded image on screen when the brain mints it a new URL",
    () =>
      Effect.gen(function* () {
        const preview = yield* previewOf(gardenBrain(), CHART);
        const s = yield* HtmlScene.make(MarkdownImageNoDeps, imageProps);

        s.loaded("preview", preview)
          .fire(Locator.tag("img"), "load")
          .loaded("preview", mintedAgain)
          .expect(shown)
          .toHaveAttribute("data-state", "loaded")
          .expect(HtmlLocator.role("img", { name: "Bed yields" }))
          .toHaveAttribute("src", REMINTED)
          .fire(Locator.tag("img"), "error")
          .expect(shown)
          .toHaveText(
            "Image unavailable · Bed yields · it could not be loaded"
          );
      })
  );

  it.effect("keeps a loaded image on screen when a refetch fails", () =>
    Effect.gen(function* () {
      const preview = yield* previewOf(gardenBrain(), CHART);
      const s = yield* HtmlScene.make(MarkdownImageNoDeps, imageProps);

      s.loaded("preview", preview)
        .fire(Locator.tag("img"), "load")
        .loadFailed(
          "preview",
          new BrainUnavailable({ brainId: BRAIN_A, reason: "not_live" })
        )
        .expect(shown)
        .toHaveAttribute("data-state", "loaded")
        .expect(HtmlLocator.role("img", { name: "Bed yields" }))
        .toHaveAttribute("src", `https://attic.example${MINTED}`);
    })
  );

  it.effect("puts a folder image in a reply and opens it in the lightbox", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReplyHost, {
        text: `The yields:\n\n![Bed yields](${CHART})`,
      });

      s.expect(HtmlLocator.role("img", { name: "Bed yields" }))
        .toBeAbsent()
        .childEmit(
          MarkdownImageNoDeps,
          "entry:9:image:0",
          MarkdownImageEvents.Opened({
            url: `https://attic.example${MINTED}`,
            alt: "Bed yields",
          })
        )
        .expect(Locator.tag("output"))
        .toHaveText(`https://attic.example${MINTED}`);
    })
  );

  it.effect("shows folder images in a sent message and a reply", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .keepPending("checkpoints")
        .loaded("transcript", chartTranscript)
        .expectMount(ObserveList({ id: "transcript-thread-garden" }))
        .expect(HtmlLocator.role("dialog"))
        .toBeAbsent()
        .childEmit(
          MarkdownImageNoDeps,
          "entry:1:image:0",
          MarkdownImageEvents.Opened({
            url: "https://attic.example/api/assets/signed-old",
            alt: "Old chart",
          })
        )
        .expectMount(LightboxGestures())
        .expect(HtmlLocator.role("dialog"))
        .toExist()
        .expect(HtmlLocator.role("img", { name: "Old chart" }))
        .toHaveAttribute("src", "https://attic.example/api/assets/signed-old")
        .childEmit(
          MarkdownImageNoDeps,
          "assistant:2:0:image:0",
          MarkdownImageEvents.Opened({
            url: `https://attic.example${MINTED}`,
            alt: "Bed yields",
          })
        )
        .expect(HtmlLocator.role("img", { name: "Bed yields" }))
        .toHaveAttribute("src", `https://attic.example${MINTED}`);
    })
  );

  it.effect(
    "offers drawing on an opened image, and adding it to the chat only while the thread takes messages",
    () =>
      Effect.gen(function* () {
        const placed = yield* Effect.forEach([false, true], (archived) =>
          Effect.map(HtmlScene.make(ThreadViewNoDeps, threadProps), (s) =>
            Scene.children(
              s
                .loaded("detail", detailOf(threadRecord({ archived })))
                .loaded("goal", NO_GOAL)
                .keepPending("sidebar")
                .keepPending("checkpoints")
                .loaded("transcript", chartTranscript)
                .expectMount(ObserveList({ id: "transcript-thread-garden" }))
                .childEmit(
                  MarkdownImageNoDeps,
                  "assistant:2:0:image:0",
                  MarkdownImageEvents.Opened({
                    url: `https://attic.example${MINTED}`,
                    alt: "Bed yields",
                  })
                )
                .expectMount(LightboxGestures()).view,
              ImageAnnotationNoDeps
            ).map((child) => child.props)
          )
        );

        expect(placed).toMatchObject([
          [{ canAddToChat: true }],
          [{ canAddToChat: false }],
        ]);
      })
  );

  it.effect("shows a folder image in a previewed Markdown file", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilePreviewPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        root: ROOT,
        target: {
          path: "notes/yields.md",
          line: Option.none(),
          column: Option.none(),
        },
      });

      s.loaded(
        "preview",
        FilePreview.Text({
          kind: "markdown",
          path: "notes/yields.md",
          sizeBytes: 32,
          truncated: false,
          content: "![Bed yields](../out/chart.png)",
          url: Option.none(),
        })
      )
        .childEmit(
          MarkdownImageNoDeps,
          "file:notes/yields.md:image:0",
          MarkdownImageEvents.Opened({
            url: `https://attic.example${MINTED}`,
            alt: "Bed yields",
          })
        )
        .emitted(
          FilePreviewEvents.OpenedImage({
            url: `https://attic.example${MINTED}`,
            alt: "Bed yields",
          })
        );
    })
  );

  it.effect(
    "keeps an image outside the folder as its text and a remote one as a link",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ReplyHost, {
          text: "![Saw](/home/gardener/shed/saw.png) ![South bed](https://plots.example/beds.png)",
        });

        s.expect(Locator.attr("data-slot", "remote-image"))
          .toHaveText("South bedplots.example")
          .expect(Locator.text("Saw"))
          .toExist();
      })
  );
});
