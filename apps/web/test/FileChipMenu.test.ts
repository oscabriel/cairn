import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Option, Queue, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator, Scene } from "effect/ui/testing";

import { chatMarkdown } from "../src/features/thread/ChatMarkdown.ts";
import {
  DownloadFolderFile,
  downloadFolderFileWith,
  folderDownloadFailureText,
} from "../src/features/thread/DownloadFolderFile.ts";
import {
  FileChipAction,
  FileChipMenuEvents,
  FileChipMenuNoDeps,
} from "../src/features/thread/FileChipMenu.ts";
import {
  FileTarget,
  formatPosition,
} from "../src/features/thread/FileLinks.ts";
import { FilePreviewPanelNoDeps } from "../src/features/thread/FilePreviewPanel.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import { BrainHttp, BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { CopyText } from "../src/queries/ClientCommands.ts";
import { FilePreview } from "../src/queries/FileQueries.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import { fakeBrainsLayer, jsonRoute, serverOf, urlOf } from "./FakeBrain.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const ROOT = "/home/gardener/garden";

const at = (
  path: string,
  line: Option.Option<number> = Option.none()
): FileTarget => ({ path, line, column: Option.none() });

const SOUTH = at("beds/south.ts", Option.some(12));

const chipProps = (
  target: FileTarget,
  fields: { readonly isFolder?: boolean; readonly canDownload?: boolean } = {}
) => ({
  root: ROOT,
  target,
  isFolder: fields.isFolder ?? false,
  canDownload: fields.canDownload ?? true,
  shown: formatPosition(target),
  parent: Option.none<string>(),
  copied: false,
});

const opened = MenuEvents.RequestedOpen({
  reason: "trigger-press",
  triggerId: null,
});

const folderRefusal = () =>
  new BrainRequestFailed({
    operation: "mintAssetUrl",
    reason: "refused",
    status: Option.some(409),
    code: Option.some("not_a_file"),
    detail: Option.some(
      "beds is not a regular file, so the brain does not serve it."
    ),
  });

const closed = MenuEvents.RequestedClose({ reason: "escape-key" });

const picked = (value: string) => MenuEvents.Picked({ value });

const popup = Locator.attr("data-slot", "menu");

const item = (value: string) => Locator.attr("data-menu-item", value);

const expanded = Locator.attr("aria-expanded", "true");

describe("a file chip's menu", () => {
  it.effect(
    "offers open, show in folder, download and both copies, in T3 Code's order",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FileChipMenuNoDeps, chipProps(SOUTH));

        s.expect(expanded)
          .toBeAbsent()
          .childEmit(KitMenu, "menu", opened)
          .expect(expanded)
          .toExist()
          .expect(popup)
          .toHaveText(
            "Open in panelShow in folderDownloadCopy relative pathCopy full path"
          );
      })
  );

  it.effect(
    "leaves download off a folder and off a host that cannot download, and show in folder off the root",
    () =>
      Effect.gen(function* () {
        const folder = yield* HtmlScene.make(
          FileChipMenuNoDeps,
          chipProps(at("beds"), { isFolder: true })
        );

        folder
          .childEmit(KitMenu, "menu", opened)
          .expect(popup)
          .toHaveText(
            "Open in panelShow in folderCopy relative pathCopy full path"
          );

        const root = yield* HtmlScene.make(
          FileChipMenuNoDeps,
          chipProps(at(""), { isFolder: true })
        );

        root
          .childEmit(KitMenu, "menu", opened)
          .expect(popup)
          .toHaveText("Open in panelCopy relative pathCopy full path");

        const quiet = yield* HtmlScene.make(
          FileChipMenuNoDeps,
          chipProps(SOUTH, { canDownload: false })
        );

        quiet
          .childEmit(KitMenu, "menu", opened)
          .expect(item(FileChipAction.download))
          .toBeAbsent();
      })
  );

  it.effect(
    "copies the full path with its line, and the path relative to the folder",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FileChipMenuNoDeps, chipProps(SOUTH));

        s.childEmit(KitMenu, "menu", opened)
          .childEmit(KitMenu, "menu", picked(FileChipAction.copyFull))
          .emitted(
            FileChipMenuEvents.Copied({
              text: "/home/gardener/garden/beds/south.ts:12",
            })
          )
          .expect(expanded)
          .toBeAbsent()
          .childEmit(KitMenu, "menu", opened)
          .childEmit(KitMenu, "menu", picked(FileChipAction.copyRelative))
          .emitted(FileChipMenuEvents.Copied({ text: "beds/south.ts:12" }));

        const root = yield* HtmlScene.make(
          FileChipMenuNoDeps,
          chipProps(at(""), { isFolder: true })
        );

        root
          .childEmit(KitMenu, "menu", opened)
          .childEmit(KitMenu, "menu", picked(FileChipAction.copyRelative))
          .emitted(FileChipMenuEvents.Copied({ text: "." }))
          .childEmit(KitMenu, "menu", opened)
          .childEmit(KitMenu, "menu", picked(FileChipAction.copyFull))
          .emitted(FileChipMenuEvents.Copied({ text: ROOT }));
      })
  );

  it.effect(
    "opens the file, or its folder, in the panel, and asks for a download",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FileChipMenuNoDeps, chipProps(SOUTH));

        s.childEmit(KitMenu, "menu", opened)
          .childEmit(KitMenu, "menu", picked(FileChipAction.open))
          .emitted(FileChipMenuEvents.Opened({ target: SOUTH }))
          .childEmit(KitMenu, "menu", opened)
          .childEmit(KitMenu, "menu", picked(FileChipAction.reveal))
          .emitted(FileChipMenuEvents.Opened({ target: at("beds") }))
          .childEmit(KitMenu, "menu", opened)
          .childEmit(KitMenu, "menu", picked(FileChipAction.download))
          .emitted(FileChipMenuEvents.Downloaded({ target: SOUTH }));
      })
  );

  it.effect(
    "names its file on the trigger and says when a path was copied",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FileChipMenuNoDeps, chipProps(SOUTH));

        s.expect(
          HtmlLocator.role("button", { name: "Actions for beds/south.ts:12" })
        ).toExist();

        const copied = yield* HtmlScene.make(FileChipMenuNoDeps, {
          ...chipProps(SOUTH),
          copied: true,
        });

        copied.expect(HtmlLocator.role("button", { name: "Copied" })).toExist();
      })
  );
});

const chipButton = HtmlLocator.role("button", {
  name: "Open beds/south.ts:12",
});

const RIGHT_CLICK = {
  button: 2,
  x: 40,
  y: 12,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  pointerId: 1,
  pointerType: "mouse",
} as const;

describe("a file chip", () => {
  it.effect("opens its file on a click and names its parent and line", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FileChipMenuNoDeps, {
        ...chipProps(SOUTH),
        parent: Option.some("beds"),
      });

      s.expect(chipButton)
        .toHaveText("south.tsbeds:12")
        .expect(Locator.attr("data-kind", "file"))
        .toExist()
        .click(chipButton)
        .emitted(FileChipMenuEvents.Opened({ target: SOUTH }))
        .expect(expanded)
        .toBeAbsent();
    })
  );

  it.effect(
    "opens the same menu on a right click, Shift+F10 and the menu key, and leaves other keys alone",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FileChipMenuNoDeps, chipProps(SOUTH));

        s.fire(chipButton, "contextmenu", RIGHT_CLICK)
          .expect(expanded)
          .toExist()
          .expect(popup)
          .toHaveText(
            "Open in panelShow in folderDownloadCopy relative pathCopy full path"
          )
          .childEmit(KitMenu, "menu", picked(FileChipAction.copyRelative))
          .emitted(FileChipMenuEvents.Copied({ text: "beds/south.ts:12" }))
          .expect(expanded)
          .toBeAbsent()
          .keydown(chipButton, "F10", { shift: true })
          .expect(expanded)
          .toExist()
          .childEmit(KitMenu, "menu", closed)
          .expect(expanded)
          .toBeAbsent()
          .keydown(chipButton, "ContextMenu")
          .expect(expanded)
          .toExist()
          .childEmit(KitMenu, "menu", closed)
          .keydown(chipButton, "F10")
          .expectIgnored()
          .expect(expanded)
          .toBeAbsent();
      })
  );

  it.effect(
    "grows the trigger's hit area away from the chip, on touch screens too",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FileChipMenuNoDeps, chipProps(SOUTH));
        const trigger = HtmlLocator.role("button", {
          name: "Actions for beds/south.ts:12",
        });

        s.expect(trigger)
          .toHaveAttribute(
            "class",
            /(?:^| )after:left-0 .*pointer-coarse:after:-inset-y-2\.5 pointer-coarse:after:-right-2\.5(?: |$)/u
          )
          .expect(trigger)
          .toHaveAttribute(
            "class",
            /^(?!.*after:-(?:inset-(?!y-)|left-|start-|inset-x-))/u
          );
      })
  );
});

const HostMessage = UiSchema.TaggedEnum({
  ClickedCopy: { key: Schema.String, text: Schema.String },
  Copied: { key: Schema.String },
  Wrapped: { key: Schema.String },
  OpenedImage: { url: Schema.String, alt: Schema.String },
  OpenedFile: { target: FileTarget },
  DownloadedFile: { target: FileTarget },
  Ignored: {},
});

type HostMessage = typeof HostMessage.Type;

const MarkdownHost = Html.component({
  name: "MarkdownHost",
  props: Schema.Struct({ text: Schema.String }),
  model: Schema.Struct({
    copied: Schema.Option(Schema.String),
    downloaded: Schema.Option(FileTarget),
  }),
  message: HostMessage,
}).make({
  init: () => ({ copied: Option.none(), downloaded: Option.none() }),
  update: {
    ClickedCopy: ($, { key, text }) =>
      $.run(
        CopyText.make({ text }).pipe(
          Command.match({
            onSuccess: () => HostMessage.Copied({ key }),
            onFailure: () => HostMessage.Ignored(),
          })
        )
      ),
    Copied: ($, { key }) => $.evolve({ copied: Option.some(key) }),
    Wrapped: ($) => $.model,
    OpenedImage: ($) => $.model,
    OpenedFile: ($) => $.model,
    DownloadedFile: ($, { target }) =>
      $.evolve({ downloaded: Option.some(target) }),
    Ignored: ($) => $.model,
  },
  view: (h, model) =>
    h.div.children(
      chatMarkdown<HostMessage>(
        h,
        h.props.text,
        {
          scope: "entry:7",
          copied: model.copied,
          wrapped: new Set(),
          onCopy: (key, text) => HostMessage.ClickedCopy({ key, text }),
          onToggleWrap: (key) => HostMessage.Wrapped({ key }),
          onOpenImage: (url, alt) => HostMessage.OpenedImage({ url, alt }),
          files: Option.some({
            folder: { root: ROOT, baseDir: "" },
            onOpen: (target: FileTarget) => HostMessage.OpenedFile({ target }),
            onDownload: Option.some((target: FileTarget) =>
              HostMessage.DownloadedFile({ target })
            ),
          }),
          elsewhere: Option.none(),
          folderImage: Option.none(),
          threads: Option.none(),
          runInTerminal: Option.none(),
        },
        false
      ),
      Option.isSome(model.downloaded) &&
        h.output.children(model.downloaded.value.path)
    ),
});

const chipCopied = (view: Parameters<typeof Scene.children>[0]) =>
  Scene.children(view, FileChipMenuNoDeps).map((child) =>
    Schema.decodeUnknownOption(Schema.Struct({ copied: Schema.Boolean }))(
      child.props
    ).pipe(Option.map(({ copied }) => copied))
  );

describe("file chips in a reply", () => {
  it.effect(
    "give each chip a menu whose Copy full path runs CopyText with the absolute path",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(MarkdownHost, {
          text: "Edit `beds/south.ts:12` and read [the plan](docs/plan.md).",
        });

        assert.deepStrictEqual(chipCopied(s.view), [
          Option.some(false),
          Option.some(false),
        ]);

        s.childEmit(
          FileChipMenuNoDeps,
          "entry:7:file:0",
          FileChipMenuEvents.Copied({
            text: "/home/gardener/garden/beds/south.ts:12",
          })
        ).expectExact(CopyText);

        assert.deepStrictEqual(
          s.pending.map((run) => run.command.args),
          [{ text: "/home/gardener/garden/beds/south.ts:12" }]
        );

        s.resolve(CopyText, true);

        assert.deepStrictEqual(chipCopied(s.view), [
          Option.some(true),
          Option.some(false),
        ]);

        s.childEmit(
          FileChipMenuNoDeps,
          "entry:7:file:1",
          FileChipMenuEvents.Downloaded({ target: at("docs/plan.md") })
        )
          .expect(Locator.tag("output"))
          .toHaveText("docs/plan.md");
      })
  );
});

const REPLY_ITEMS: ReadonlyArray<TranscriptItem> = [
  {
    offset: 1,
    entryId: 1,
    kind: "message",
    role: "assistant",
    from: null,
    content: [
      {
        role: "assistant",
        stopReason: "stop",
        timestamp: 1_765_000_000_000,
        content: [{ type: "text", text: "The seed list is `beds/seeds.db`." }],
      },
    ],
    data: null,
    truncated: false,
  },
];

describe("a download from a file chip in a thread", () => {
  it.effect(
    "asks the brain for the file of this thread and shows why it refused",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, {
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
        });
        const refusal = folderRefusal();

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .keepPending("checkpoints")
          .loaded(
            "transcript",
            applyEvent(
              emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
              {
                _tag: "Snapshot",
                window: {
                  entriesOffset: 0,
                  activeEntries: REPLY_ITEMS.length,
                  items: REPLY_ITEMS,
                },
              }
            )
          )
          .expectMount(ObserveList({ id: "transcript-thread-garden" }));

        const chips = Scene.children(s.view, FileChipMenuNoDeps);

        assert.strictEqual(chips.length, 1);

        s.childEmit(
          FileChipMenuNoDeps,
          chips[0]?.key ?? "",
          FileChipMenuEvents.Downloaded({ target: at("beds/seeds.db") })
        ).expectExact(DownloadFolderFile);

        assert.deepStrictEqual(
          s.pending.map((run) => run.command.args),
          [{ brainId: BRAIN_A, threadId: THREAD, path: "beds/seeds.db" }]
        );

        s.fail(DownloadFolderFile, refusal)
          .expect(Locator.text(folderDownloadFailureText(refusal)))
          .toExist();
      })
  );
});

describe("a download from a file chip in the file panel", () => {
  it.effect("says in the panel why the brain would not hand it over", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilePreviewPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
        root: ROOT,
        target: at("beds/plan.md"),
      });
      const refusal = folderRefusal();

      s.loaded(
        "preview",
        FilePreview.Text({
          kind: "markdown",
          path: "beds/plan.md",
          sizeBytes: 30,
          truncated: false,
          content: "Keep `beds/seeds.db` closed.",
          url: Option.none(),
        })
      )
        .childEmit(
          FileChipMenuNoDeps,
          "file:beds/plan.md:file:0",
          FileChipMenuEvents.Downloaded({ target: at("beds/seeds.db") })
        )
        .expectExact(DownloadFolderFile);

      assert.deepStrictEqual(
        s.pending.map((run) => run.command.args),
        [{ brainId: BRAIN_A, threadId: THREAD, path: "beds/seeds.db" }]
      );

      s.fail(DownloadFolderFile, refusal)
        .expect(Locator.attr("data-slot", "file-preview-failure"))
        .toHaveText(folderDownloadFailureText(refusal));
    })
  );
});

const ATTIC_TARGET: BrainTarget = {
  baseUrl: urlOf("http://attic.example.test"),
  token: Option.some(Redacted.make("attic-token")),
};

const MINT_PATH = "/api/assets/url";

const FOLDER_REFUSAL = {
  code: "not_a_file",
  message: "beds is not a regular file, so the brain does not serve it.",
};

const saved: Array<{ readonly href: string; readonly name: string }> = [];

const keepClicks = (event: Event) => {
  const { target } = event;

  if (target instanceof HTMLAnchorElement) {
    event.preventDefault();
    saved.push({ href: target.href, name: target.download });
  }
};

const downloadOf = (path: string) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const seen: Array<SeenRequest> = [];
    const dials = yield* Queue.unbounded<Dial>();
    const refusesFolder = jsonRoute(
      attic,
      "POST",
      MINT_PATH,
      () => FOLDER_REFUSAL,
      409
    );
    const signs = jsonRoute(attic, "POST", MINT_PATH, () => ({
      url: "/api/assets/minted",
      expiresAt: 1_900_000_000_000,
    }));

    attic.routes.push((request) =>
      Option.contains(request.body, mintOf("beds"))
        ? refusesFolder(request)
        : signs(request)
    );

    saved.length = 0;
    globalThis.document.addEventListener("click", keepClicks, true);

    const exit = yield* Effect.gen(function* () {
      const download = downloadFolderFileWith(
        BrainAccess.of({
          targetOf: () => Effect.succeed(ATTIC_TARGET),
          report: () => Effect.void,
        }),
        yield* BrainHttp
      );

      return yield* Effect.exit(
        download({ brainId: BRAIN_A, threadId: THREAD, path })
      );
    }).pipe(
      Effect.provide(fakeBrainsLayer([attic], seen, dials, false)),
      Effect.ensuring(
        Effect.sync(() => {
          globalThis.document.removeEventListener("click", keepClicks, true);
        })
      )
    );

    return {
      exit,
      saved: [...saved],
      minted: seen
        .filter((request) => request.path === "/api/assets/url")
        .map((request) => Option.getOrElse(request.body, () => "")),
    };
  });

const mintOf = (path: string) =>
  JSON.stringify({
    resource: { _tag: "ThreadFile", threadId: THREAD, path },
    download: true,
  });

describe("downloading a file of the thread's folder", () => {
  it.effect(
    "saves any file, text, image or binary, from a download address the brain signed",
    () =>
      Effect.gen(function* () {
        const files = ["beds/south.ts", "beds/map.png", "beds/seeds.db"];
        const runs = yield* Effect.forEach(files, downloadOf);

        assert.deepStrictEqual(
          runs.map(({ exit }) => Exit.isSuccess(exit)),
          [true, true, true]
        );
        assert.deepStrictEqual(
          runs.flatMap(({ minted }) => minted),
          files.map(mintOf)
        );
        assert.deepStrictEqual(
          runs.flatMap(({ saved: clicks }) => clicks),
          [
            {
              href: "http://attic.example.test/api/assets/minted",
              name: "south.ts",
            },
            {
              href: "http://attic.example.test/api/assets/minted",
              name: "map.png",
            },
            {
              href: "http://attic.example.test/api/assets/minted",
              name: "seeds.db",
            },
          ]
        );
      })
  );

  it.effect(
    "says why when the brain will not sign the address, and saves nothing",
    () =>
      Effect.gen(function* () {
        const folder = yield* downloadOf("beds");

        assert.deepStrictEqual(
          Option.map(
            Exit.findErrorOption(folder.exit),
            folderDownloadFailureText
          ),
          Option.some(
            "The file did not download. The brain refused the request (refused: not_a_file). beds is not a regular file, so the brain does not serve it."
          )
        );
        assert.deepStrictEqual(folder.saved, []);
      })
  );
});
