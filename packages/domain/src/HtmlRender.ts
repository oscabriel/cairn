import { Option, Schema } from "effect";

import { AttachmentId } from "./Ids.ts";
import { PositiveInt, TrimmedNonEmptyString } from "./Types.ts";

export const HTML_PREVIEW_TOOL = "html_preview";

export const HTML_RENDER_TOOL = "html_render";

export const HTML_RENDER_MIN_HEIGHT = 80;

export const HTML_RENDER_MAX_HEIGHT = 2000;

export const HTML_RENDER_MAX_FIT_HEIGHT = 20_000;

export const HTML_RENDER_MAX_TITLE_LENGTH = 200;

export const HTML_RENDER_MAX_HTML_CHARS = 512_000;

export const HTML_RENDER_MAX_MEASURED_WIDTHS = 24;

export const HTML_RENDER_COLUMN_WIDTH = 720;

export const HTML_RENDER_PHONE_WIDTH = 350;

export const HTML_RENDER_MEASURE_WIDTHS: ReadonlyArray<number> = [
  320, 375, 430, 520, 640, 728, 860, 1000, 1144,
];

export const HtmlRenderHeight = Schema.Int.check(
  Schema.isBetween({
    minimum: HTML_RENDER_MIN_HEIGHT,
    maximum: HTML_RENDER_MAX_HEIGHT,
  })
);

export const HtmlRenderTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(HTML_RENDER_MAX_TITLE_LENGTH)
);

export const MeasuredHeight = Schema.Tuple([PositiveInt, HtmlRenderHeight]);

export type MeasuredHeight = typeof MeasuredHeight.Type;

export const HtmlRenderRef = Schema.Struct({
  attachmentId: AttachmentId,
  title: HtmlRenderTitle,
  height: HtmlRenderHeight,
  heights: Schema.Array(MeasuredHeight).check(
    Schema.isMaxLength(HTML_RENDER_MAX_MEASURED_WIDTHS)
  ),
});

export type HtmlRenderRef = typeof HtmlRenderRef.Type;

export const HtmlRenderDetails = Schema.Struct({ htmlRender: HtmlRenderRef });

export type HtmlRenderDetails = typeof HtmlRenderDetails.Type;

const decodeDetails = Schema.decodeUnknownOption(HtmlRenderDetails);

export const htmlRenderOfDetails = (
  details: unknown
): Option.Option<HtmlRenderRef> =>
  Option.map(decodeDetails(details), (decoded) => decoded.htmlRender);

export const clampHtmlRenderHeight = (height: number): number =>
  Math.min(
    HTML_RENDER_MAX_HEIGHT,
    Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(height))
  );

export const htmlRenderTitleOf = (title: string): string =>
  title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH).trim() || "Page";

export const htmlRenderFileName = (title: string): string => {
  const name = title
    .replaceAll(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 120)
    .trim();

  return `${name === "" ? "Page" : name}.html`;
};

const tallerNear = (
  heights: ReadonlyArray<MeasuredHeight>,
  width: number
): Option.Option<number> => {
  const above = heights.findIndex(([measured]) => measured >= width);
  const high = above === -1 ? heights.length - 1 : above;
  const highEntry = heights[high];

  if (highEntry === undefined) {
    return Option.none();
  }

  const low = highEntry[0] === width ? highEntry : heights[high - 1];

  return Option.some(Math.max(low?.[1] ?? highEntry[1], highEntry[1]));
};

export const sortedHeights = (
  heights: ReadonlyArray<MeasuredHeight>
): ReadonlyArray<MeasuredHeight> =>
  heights.toSorted(([left], [right]) => left - right);

export const htmlRenderFrameHeight = (
  ref: HtmlRenderRef,
  width: number,
  liveHeight: Option.Option<number>
): number => {
  if (Option.isSome(liveHeight)) {
    return Math.min(
      HTML_RENDER_MAX_FIT_HEIGHT,
      Math.max(HTML_RENDER_MIN_HEIGHT, Math.ceil(liveHeight.value))
    );
  }

  return clampHtmlRenderHeight(
    Option.getOrElse(
      tallerNear(sortedHeights(ref.heights), width),
      () => ref.height
    )
  );
};

export const HtmlRenderAppearance = Schema.Literals(["dark", "light"]);

export type HtmlRenderAppearance = typeof HtmlRenderAppearance.Type;

export const HTML_RENDER_THEME_VARIABLES: ReadonlyArray<string> = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--border",
  "--input",
  "--ring",
  "--destructive",
  "--warning",
  "--success",
  "--info",
  "--code-background",
  "--code-foreground",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-6",
  "--radius",
  "--font-sans",
  "--font-mono",
];

export const HtmlRenderTheme = Schema.Struct({
  appearance: HtmlRenderAppearance,
  variables: Schema.Record(Schema.String, Schema.String),
});

export type HtmlRenderTheme = typeof HtmlRenderTheme.Type;

export const HTML_RENDER_FRAME_FONTS = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
} as const;

export const THEME_FRAGMENT_KEY = "cairn-theme";

export const HOST_CONTEXT_CHANGED = "ui/notifications/host-context-changed";

export const SIZE_CHANGED = "ui/notifications/size-changed";

export const OPEN_LINK = "ui/open-link";

export const OPEN_IMAGE = "cairn/notifications/open-image";

export const PRESSED_ESCAPE = "cairn/notifications/pressed-escape";

export const htmlRenderThemeFragment = (theme: HtmlRenderTheme): string =>
  `#${THEME_FRAGMENT_KEY}=${encodeURIComponent(JSON.stringify(theme))}`;

export const htmlRenderThemeMessage = (theme: HtmlRenderTheme) =>
  ({
    jsonrpc: "2.0",
    method: HOST_CONTEXT_CHANGED,
    params: {
      theme: theme.appearance,
      styles: { variables: theme.variables },
    },
  }) as const;

export const htmlRenderResult = (id: string | number) =>
  ({ jsonrpc: "2.0", id, result: {} }) as const;

const SizeChanged = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.Literal(SIZE_CHANGED),
  params: Schema.Struct({
    height: Schema.Finite.check(Schema.isGreaterThan(0)),
  }),
});

const HttpUrl = Schema.String.check(
  Schema.isMaxLength(8192),
  Schema.isPattern(/^https?:\/\//iu)
);

const OpenLink = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Union([Schema.String, Schema.Finite]),
  method: Schema.Literal(OPEN_LINK),
  params: Schema.Struct({ url: HttpUrl }),
});

const ImageSource = Schema.String.check(
  Schema.isPattern(/^(?:https?:\/\/|data:image\/)/iu)
);

const OpenImage = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.Literal(OPEN_IMAGE),
  params: Schema.Struct({
    src: ImageSource,
    name: Schema.optionalKey(Schema.String),
  }),
});

const PressedEscape = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.Literal(PRESSED_ESCAPE),
});

export type FrameRequest =
  | { readonly _tag: "Resized"; readonly height: number }
  | { readonly _tag: "PressedEscape" }
  | {
      readonly _tag: "OpenedLink";
      readonly id: string | number;
      readonly url: string;
    }
  | {
      readonly _tag: "OpenedImage";
      readonly src: string;
      readonly alt: string;
    };

const decodeSizeChanged = Schema.decodeUnknownOption(SizeChanged);

const decodeOpenLink = Schema.decodeUnknownOption(OpenLink);

const decodeOpenImage = Schema.decodeUnknownOption(OpenImage);

const decodePressedEscape = Schema.decodeUnknownOption(PressedEscape);

export const frameRequestOf = (data: unknown): Option.Option<FrameRequest> =>
  Option.firstSomeOf([
    Option.map(decodeSizeChanged(data), (message): FrameRequest => ({
      _tag: "Resized",
      height: message.params.height,
    })),
    Option.map(decodeOpenLink(data), (message): FrameRequest => ({
      _tag: "OpenedLink",
      id: message.id,
      url: message.params.url,
    })),
    Option.map(decodeOpenImage(data), (message): FrameRequest => ({
      _tag: "OpenedImage",
      src: message.params.src,
      alt:
        (message.params.name ?? "")
          .trim()
          .slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "Image",
    })),
    Option.map(decodePressedEscape(data), (): FrameRequest => ({
      _tag: "PressedEscape",
    })),
  ]);
