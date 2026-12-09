import {
  frameRequestOf,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_FRAME_FONTS,
  HTML_RENDER_THEME_VARIABLES,
  HtmlRenderRef,
  htmlRenderFrameHeight,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
} from "@cairn/domain/HtmlRender";
import type { HtmlRenderTheme } from "@cairn/domain/HtmlRender";
import { BrainId } from "@cairn/domain/Ids";
import type { AttachmentId } from "@cairn/domain/Ids";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { BrainAccess } from "../../queries/BrainAccess.ts";
import { BrainHttp } from "../../queries/BrainHttp.ts";

export const FRAME_SANDBOX = "allow-scripts allow-forms";

export const FRAME_SILENCE_MS = 6000;

export const HtmlRenderSizing = Schema.Literals(["fit", "fill"]);

export type HtmlRenderSizing = typeof HtmlRenderSizing.Type;

export type FrameState = "loading" | "ready" | "failed";

export interface FrameImage {
  readonly src: string;
  readonly alt: string;
}

export const pageTheme = (root: HTMLElement): HtmlRenderTheme => {
  const style = getComputedStyle(root);
  const variables: Record<string, string> = {};

  for (const name of HTML_RENDER_THEME_VARIABLES) {
    const value = style.getPropertyValue(name).trim();

    if (value !== "") {
      variables[name] = value;
    }
  }

  variables["--font-sans"] = HTML_RENDER_FRAME_FONTS.sans;
  variables["--font-mono"] = HTML_RENDER_FRAME_FONTS.mono;

  return {
    appearance: root.classList.contains("dark") ? "dark" : "light",
    variables,
  };
};

export const isInlineImage = (src: string): boolean =>
  /^data:image\//iu.test(src);

interface FrameHooks {
  readonly onImage: (image: FrameImage) => void;
  readonly onReload: () => void;
}

interface BoundFrame {
  readonly show: (url: string) => void;
  readonly fail: () => void;
  readonly release: () => void;
}

const openOutside = (url: string) => {
  window.open(url, "_blank", "noopener,noreferrer");
};

const bindFrame = (
  node: HTMLElement,
  render: HtmlRenderRef,
  sizing: HtmlRenderSizing,
  hooks: FrameHooks
): BoundFrame => {
  const frame = node.querySelector("iframe");
  const root = document.documentElement;
  let width = node.clientWidth;
  let live = Option.none<number>();
  let sentTheme = "";
  let silence: ReturnType<typeof setTimeout> | undefined;

  const setState = (state: FrameState) => {
    node.dataset.state = state;
  };

  const fit = () => {
    if (sizing === "fit" && width > 0) {
      node.style.height = `${String(htmlRenderFrameHeight(render, width, live))}px`;
    }
  };

  const postTheme = (force: boolean) => {
    const theme = pageTheme(root);
    const key = JSON.stringify(theme);

    if ((force || key !== sentTheme) && frame?.contentWindow) {
      sentTheme = key;
      frame.contentWindow.postMessage(htmlRenderThemeMessage(theme), "*");
    }
  };

  const onMessage = (event: MessageEvent) => {
    if (frame === null || event.source !== frame.contentWindow) {
      return;
    }

    Option.map(frameRequestOf(event.data), (request) => {
      if (request._tag === "Resized") {
        clearTimeout(silence);
        setState("ready");
        live = Option.some(request.height);
        fit();
      } else if (request._tag === "OpenedLink") {
        openOutside(request.url);
      } else if (request._tag === "PressedEscape") {
        frame.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
        );
      } else if (isInlineImage(request.src)) {
        hooks.onImage({ src: request.src, alt: request.alt });
      } else {
        openOutside(request.src);
      }
    });
  };

  const onLoad = () => {
    postTheme(true);
    clearTimeout(silence);
    silence = setTimeout(() => {
      if (node.dataset.state === "loading") {
        setState("failed");
      }
    }, FRAME_SILENCE_MS);
  };

  const onClick = (event: MouseEvent) => {
    const { target } = event;

    if (
      target instanceof Element &&
      target.closest("[data-slot=html-render-reload]") !== null
    ) {
      hooks.onReload();
    }
  };

  const resize = new ResizeObserver(() => {
    if (node.clientWidth !== width) {
      width = node.clientWidth;
      fit();
    }
  });

  const themeWatch = new MutationObserver(() => {
    postTheme(false);
  });

  window.addEventListener("message", onMessage);
  frame?.addEventListener("load", onLoad);
  node.addEventListener("click", onClick);
  resize.observe(node);
  themeWatch.observe(root, {
    attributes: true,
    attributeFilter: ["class", "style", "data-ui"],
  });
  fit();

  return {
    show: (url) => {
      if (frame === null) {
        return;
      }

      const theme = pageTheme(root);

      sentTheme = JSON.stringify(theme);
      live = Option.none();
      setState("loading");
      frame.src = `${url}${htmlRenderThemeFragment(theme)}`;
      fit();
    },
    fail: () => {
      setState("failed");
    },
    release: () => {
      window.removeEventListener("message", onMessage);
      frame?.removeEventListener("load", onLoad);
      node.removeEventListener("click", onClick);
      resize.disconnect();
      themeWatch.disconnect();
      clearTimeout(silence);
    },
  };
};

const HtmlRenderFrameArgs = Schema.Struct({
  brainId: BrainId,
  render: HtmlRenderRef,
  sizing: HtmlRenderSizing,
});

export const RunHtmlRenderFrame = Mount.makeStream(
  "RunHtmlRenderFrame",
  { args: HtmlRenderFrameArgs },
  (node: HTMLElement, first) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const access = yield* BrainAccess;
        const http = yield* BrainHttp;

        const mint = (brainId: BrainId, attachmentId: AttachmentId) =>
          Effect.gen(function* () {
            const target = yield* access.targetOf(brainId);
            const minted = yield* http.mintAssetUrl(target, {
              resource: {
                _tag: "Attachment",
                attachmentId,
                variant: "original",
              },
            });

            return Option.some(`${target.baseUrl}${minted.url}`);
          }).pipe(
            Effect.catchTags({
              BrainUnavailable: () => Effect.succeed(Option.none<string>()),
              BrainRequestFailed: () => Effect.succeed(Option.none<string>()),
            })
          );

        return Stream.callback<FrameImage>((queue) =>
          Effect.gen(function* () {
            const reloads = yield* Queue.unbounded<boolean>();
            const bound = yield* Effect.acquireRelease(
              Effect.sync(() =>
                bindFrame(node, first.render, first.sizing, {
                  onImage: (image) => {
                    Queue.offerUnsafe(queue, image);
                  },
                  onReload: () => {
                    Queue.offerUnsafe(reloads, true);
                  },
                })
              ),
              (frame) => Effect.sync(frame.release)
            );

            yield* Stream.fromQueue(reloads).pipe(
              Stream.runForEach(() =>
                Effect.flatMap(
                  mint(first.brainId, first.render.attachmentId),
                  (url) =>
                    Effect.sync(() => {
                      Option.match(url, {
                        onNone: bound.fail,
                        onSome: bound.show,
                      });
                    })
                )
              ),
              Effect.forkScoped
            );
            yield* Queue.offer(reloads, true);
          })
        );
      })
    )
);

export interface HtmlRenderFrameOptions<Msg> {
  readonly brainId: BrainId;
  readonly render: HtmlRenderRef;
  readonly sizing: HtmlRenderSizing;
  readonly onOpenImage: (image: FrameImage) => Msg;
}

export const htmlRenderFrame = <Msg>(
  h: Html.H<Msg>,
  options: HtmlRenderFrameOptions<Msg>
) =>
  h.div
    .key(`${options.sizing}:${options.render.attachmentId}`)
    .attrs({ "data-slot": "html-render", "data-state": "loading" })
    .class(
      options.sizing === "fit"
        ? "group/frame relative w-full overflow-hidden"
        : "group/frame relative size-full overflow-hidden"
    )
    .style(
      options.sizing === "fit"
        ? {
            height: `${String(htmlRenderFrameHeight(options.render, HTML_RENDER_COLUMN_WIDTH, Option.none()))}px`,
          }
        : {}
    )
    .onMount(
      RunHtmlRenderFrame({
        brainId: options.brainId,
        render: options.render,
        sizing: options.sizing,
      }).pipe(Mount.map(options.onOpenImage))
    )
    .children(
      h.iframe
        .attrs({
          title: options.render.title,
          sandbox: FRAME_SANDBOX,
          referrerpolicy: "no-referrer",
          "data-slot": "html-render-frame",
        })
        .class(
          "block size-full border-0 bg-transparent transition-opacity duration-150 group-data-[state=failed]/frame:opacity-0 group-data-[state=loading]/frame:opacity-0"
        ),
      h.div
        .attrs({ "data-slot": "html-render-failed", role: "status" })
        .class(
          "absolute inset-0 hidden flex-col items-center justify-center gap-(--space-2) rounded-(--radius-medium) border border-dashed border-stroke-2 p-(--space-4) text-center text-ink-2 group-data-[state=failed]/frame:flex",
          TYPE.small
        )
        .children(
          h.span.children(`"${options.render.title}" could not be loaded.`),
          h.button
            .attrs({ type: "button", "data-slot": "html-render-reload" })
            .class(
              classNames(
                "inline-flex cursor-pointer items-center gap-1 rounded-(--radius-small) px-2 py-1 text-ink-1 hover:bg-select-2",
                FOCUS_RING
              )
            )
            .children(Icon(h, "RotateCw", "small"), "Reload")
        )
    );
