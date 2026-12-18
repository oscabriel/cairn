import path from "node:path";

import type { AttachmentClaim } from "@cairn/domain/aggregates/Attachment";
import {
  clampHtmlRenderHeight,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_MAX_MEASURED_WIDTHS,
  HTML_RENDER_MEASURE_WIDTHS,
  htmlRenderFileName,
  htmlRenderThemeFragment,
  htmlRenderTitleOf,
} from "@cairn/domain/HtmlRender";
import type {
  HtmlRenderAppearance,
  HtmlRenderRef,
  MeasuredHeight,
} from "@cairn/domain/HtmlRender";
import { AttachmentId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import type { AttachmentRef } from "@cairn/domain/Types";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";

import { AttachmentStore } from "../attachments/AttachmentStore.ts";
import { HtmlBrowser } from "./HeadlessChrome.ts";
import type { PageCapture } from "./HeadlessChrome.ts";
import {
  dataUriPrefixOf,
  injectBootstrap,
  isImageBytes,
  localImagesOf,
  MAX_IMAGE_BYTES,
  MAX_PAGE_BYTES,
  MEASURE_FONTS,
  MIB,
  pageTheme,
  viewportHeightUnitOf,
} from "./HtmlPage.ts";
import type { PageNetwork } from "./PublicProxy.ts";

export class HtmlRenderError extends Schema.TaggedError<HtmlRenderError>()(
  "HtmlRenderError",
  { message: Schema.String }
) {}

export class HtmlRenderRegistrar extends Context.Service<
  HtmlRenderRegistrar,
  {
    register(
      ref: AttachmentRef,
      claim: AttachmentClaim
    ): Effect.Effect<void, HtmlRenderError>;
  }
>()("cairn/harness/html/HtmlRender/HtmlRenderRegistrar") {}

export interface PageSource {
  readonly html: string;
  readonly imageFolder: Option.Option<string>;
}

export interface PageToShow extends PageSource {
  readonly network: PageNetwork;
}

const outsideText = (source: PageSource): string =>
  Option.isSome(source.imageFolder)
    ? "which lies outside the thread's folder and the brain's attachments. Copy it into the thread's folder first."
    : "which is not one of the brain's attachments. A project thread's pages show only attached images; ask a subagent to build a page that needs a file from the project.";

export interface PreviewRequest extends PageToShow {
  readonly width: Option.Option<number>;
  readonly appearance: Option.Option<HtmlRenderAppearance>;
}

export interface RenderRequest extends PageToShow {
  readonly title: string;
  readonly height: number;
  readonly threadId: ThreadId;
  readonly callId: string;
}

const encoder = new TextEncoder();

const browserFailure = (failure: { readonly message: string }) =>
  new HtmlRenderError({ message: failure.message });

const refused = (message: string) => new HtmlRenderError({ message });

const megabytes = (bytes: number): string => `${String(bytes / MIB)} MiB`;

const isInside = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);

  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
};

const hexOf = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const measureFragment = (appearance: HtmlRenderAppearance): string =>
  htmlRenderThemeFragment(pageTheme(appearance, MEASURE_FONTS));

export const measuredHeightsOf = (
  measured: ReadonlyArray<readonly [number, number]>
): ReadonlyArray<MeasuredHeight> =>
  measured
    .filter(([, height]) => height > 0)
    .slice(0, HTML_RENDER_MAX_MEASURED_WIDTHS)
    .map(([width, height]) => [width, clampHtmlRenderHeight(height)] as const);

export class HtmlRender extends Context.Service<
  HtmlRender,
  {
    prepare(source: PageSource): Effect.Effect<string, HtmlRenderError>;
    preview(
      request: PreviewRequest
    ): Effect.Effect<PageCapture & { readonly width: number }, HtmlRenderError>;
    publish(request: RenderRequest): Effect.Effect<
      {
        readonly ref: HtmlRenderRef;
        readonly measureFailure: Option.Option<string>;
      },
      HtmlRenderError
    >;
  }
>()("cairn/harness/html/HtmlRender") {
  static readonly layerNoDeps = Layer.effect(
    HtmlRender,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const store = yield* AttachmentStore;
      const browser = yield* HtmlBrowser;
      const registrar = yield* HtmlRenderRegistrar;
      const random = yield* SecureRandom.SecureRandom;

      const realPathOf = (file: string) =>
        fs.realPath(file).pipe(Effect.option);

      const rootsFor = (imageFolder: Option.Option<string>) =>
        Effect.map(
          Effect.forEach(
            [...Option.toArray(imageFolder), store.directory],
            realPathOf
          ),
          (roots) => roots.flatMap(Option.toArray)
        );

      const inlined = Effect.fnUntraced(function* (
        file: string,
        roots: ReadonlyArray<string>,
        outside: string
      ) {
        const real = yield* realPathOf(file);

        if (Option.isNone(real)) {
          return yield* refused(
            `The page names the image ${file}, which does not exist. Fix the path or leave the image out.`
          );
        }

        if (!roots.some((root) => isInside(root, real.value))) {
          return yield* refused(`The page names the image ${file}, ${outside}`);
        }

        const info = yield* fs
          .stat(real.value)
          .pipe(
            Effect.mapError(() =>
              refused(`The image ${file} could not be read.`)
            )
          );

        if (info.type !== "File") {
          return yield* refused(`${file} is not a file.`);
        }

        if (Number(info.size) > MAX_IMAGE_BYTES) {
          return yield* refused(
            `The image ${file} is larger than ${megabytes(MAX_IMAGE_BYTES)}. Shrink it or leave it out.`
          );
        }

        const bytes = yield* fs
          .readFile(real.value)
          .pipe(
            Effect.mapError(() =>
              refused(`The image ${file} could not be read.`)
            )
          );

        if (bytes.byteLength > MAX_IMAGE_BYTES) {
          return yield* refused(
            `The image ${file} is larger than ${megabytes(MAX_IMAGE_BYTES)}. Shrink it or leave it out.`
          );
        }

        if (!isImageBytes(bytes)) {
          return yield* refused(
            `${file} is named like an image but its bytes are not one.`
          );
        }

        return `${dataUriPrefixOf(file)}${Buffer.from(bytes).toString("base64")}`;
      });

      const prepare = Effect.fn("HtmlRender.prepare")(function* (
        source: PageSource
      ) {
        const unit = viewportHeightUnitOf(source.html);

        if (Option.isSome(unit)) {
          return yield* refused(
            `The page uses ${unit.value}. Viewport height units are refused because the frame grows to fit the page, so they would grow without end. Give fixed pixel heights instead, or let the content set the height.`
          );
        }

        const references = localImagesOf(source.html);
        const paths = [...new Set(references.map((each) => each.path))];
        const roots = yield* rootsFor(source.imageFolder);
        const uris = new Map<string, string>();
        let total = encoder.encode(source.html).byteLength;

        for (const file of paths) {
          const uri = yield* inlined(file, roots, outsideText(source));
          const uses = references.filter((each) => each.path === file).length;

          total += uses * uri.length;

          if (total > MAX_PAGE_BYTES) {
            return yield* refused(
              `The page with its images inlined is larger than ${megabytes(MAX_PAGE_BYTES)}. Use fewer or smaller images.`
            );
          }

          uris.set(file, uri);
        }

        const parts: Array<string> = [];
        let at = 0;

        for (const reference of references) {
          parts.push(
            source.html.slice(at, reference.start),
            uris.get(reference.path) ?? reference.path
          );
          at = reference.end;
        }

        parts.push(source.html.slice(at));

        return injectBootstrap(parts.join(""));
      });

      const preview = Effect.fn("HtmlRender.preview")(function* (
        request: PreviewRequest
      ) {
        const html = yield* prepare(request);
        const width = Option.getOrElse(
          request.width,
          () => HTML_RENDER_COLUMN_WIDTH
        );
        const capture = yield* browser
          .capture({
            html,
            width,
            fragment: measureFragment(
              Option.getOrElse(request.appearance, () => "dark" as const)
            ),
            network: request.network,
          })
          .pipe(Effect.mapError(browserFailure));

        return { ...capture, width };
      });

      const measured = (html: string, network: PageNetwork) =>
        browser
          .measure({
            html,
            widths: HTML_RENDER_MEASURE_WIDTHS,
            fragment: measureFragment("dark"),
            network,
          })
          .pipe(
            Effect.map(
              (
                heights
              ): readonly [
                ReadonlyArray<MeasuredHeight>,
                Option.Option<string>,
              ] => [measuredHeightsOf(heights), Option.none()]
            ),
            Effect.catchTag("HtmlBrowserError", (failure) =>
              Effect.as(
                Effect.logWarning("html render was not measured").pipe(
                  Effect.annotateLogs({
                    event: "html_render.unmeasured",
                    reason: failure.reason,
                  })
                ),
                [[], Option.some(failure.message)] as const
              )
            )
          );

      const publish = Effect.fn("HtmlRender.publish")(function* (
        request: RenderRequest
      ) {
        const title = htmlRenderTitleOf(request.title);
        const html = yield* prepare(request);
        const bytes = encoder.encode(html);

        if (bytes.byteLength > MAX_PAGE_BYTES) {
          return yield* refused(
            `The page is larger than ${megabytes(MAX_PAGE_BYTES)}. Make it smaller.`
          );
        }

        const id = AttachmentId.make(
          `att-${hexOf(yield* random.randomBytes(12))}`
        );
        const [heights, measureFailure] = yield* measured(
          html,
          request.network
        );
        const stored = yield* store
          .receive(id, bytes.byteLength, Stream.make(bytes))
          .pipe(
            Effect.mapError((error) =>
              refused(`The page could not be stored: ${error.message}`)
            )
          );
        const ref: AttachmentRef = {
          id,
          name: htmlRenderFileName(title),
          mimeType: "text/html",
          sizeBytes: stored.sizeBytes,
          kind: "html",
          sha256: stored.sha256,
        };

        yield* registrar
          .register(ref, {
            threadId: request.threadId,
            requestId: RequestId.make(`html-render:${request.callId}`),
          })
          .pipe(Effect.onError(() => Effect.ignore(store.remove(id))));

        return {
          ref: {
            attachmentId: id,
            title,
            height: clampHtmlRenderHeight(request.height),
            heights,
          },
          measureFailure,
        };
      });

      return HtmlRender.of({ prepare, preview, publish });
    })
  );
}
