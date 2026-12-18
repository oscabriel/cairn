import {
  HTML_PREVIEW_TOOL,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_MAX_HEIGHT,
  HTML_RENDER_MAX_HTML_CHARS,
  HTML_RENDER_MAX_TITLE_LENGTH,
  HTML_RENDER_MIN_HEIGHT,
  HTML_RENDER_PHONE_WIDTH,
  HTML_RENDER_TOOL,
  HtmlRenderAppearance,
} from "@cairn/domain/HtmlRender";
import { isReadOnlyMode } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  Extension,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { defineExtension } from "@earendil-works/pi-durable";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Result,
  Schema,
} from "effect";

import { LAYOUT_GUIDE, PAGE_RULES, THEME_GUIDE } from "../html/HtmlPage.ts";
import { HtmlRender } from "../html/HtmlRender.ts";
import type { HtmlRenderError } from "../html/HtmlRender.ts";
import type { PageNetwork } from "../html/PublicProxy.ts";
import { durableRunner } from "../pi/Durable.ts";
import type { DurableRunner } from "../pi/Durable.ts";
import { errorResult, toolScopeOf } from "./CodingTools.ts";
import type { ToolCallScope } from "./CodingTools.ts";
import { confinedToProject } from "./RoleGate.ts";
import { toolArgumentsDecoder, toolParameters } from "./SchemaParams.ts";

export const HTML_RENDER_EXTENSION = "cairn.html-render";

export const MIN_PREVIEW_WIDTH = 240;

export const MAX_PREVIEW_WIDTH = 1600;

const PageHtml = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(HTML_RENDER_MAX_HTML_CHARS)
).annotate({
  description:
    "The whole page: one self-contained HTML document with inline <style> and <script>.",
});

export const PreviewArgs = Schema.Struct({
  html: PageHtml,
  width: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({
        minimum: MIN_PREVIEW_WIDTH,
        maximum: MAX_PREVIEW_WIDTH,
      })
    ).annotate({
      description: `Viewport width in pixels. Defaults to ${String(HTML_RENDER_COLUMN_WIDTH)}, the reply column on a desktop; ${String(HTML_RENDER_PHONE_WIDTH)} shows a phone.`,
    })
  ),
  appearance: Schema.optionalKey(
    HtmlRenderAppearance.annotate({
      description: "Light or dark theme. Defaults to dark.",
    })
  ),
});

export type PreviewArgs = typeof PreviewArgs.Type;

export const RenderArgs = Schema.Struct({
  html: PageHtml,
  title: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(HTML_RENDER_MAX_TITLE_LENGTH)
  ).annotate({
    description:
      "A short name for the page, shown in the work log and the fullscreen view.",
  }),
  height: Schema.Int.check(
    Schema.isBetween({
      minimum: HTML_RENDER_MIN_HEIGHT,
      maximum: HTML_RENDER_MAX_HEIGHT,
    })
  ).annotate({
    description: `Your best estimate of the page's height in pixels at ${String(HTML_RENDER_COLUMN_WIDTH)}px wide, from the content height html_preview reported. The frame opens at this height and then fits the page.`,
  }),
});

export type RenderArgs = typeof RenderArgs.Type;

export const PREVIEW_DESCRIPTION = [
  "Render an HTML page in a headless browser and look at it: returns a screenshot, the page's content height, and its console output and uncaught errors. Nothing is shown to the reader.",
  "Preview every page before html_render, and preview again after each fix until the screenshot looks right and the console is clean. Check a phone width too when the layout has columns.",
  "Write the page as html_render describes.",
  PAGE_RULES,
].join(" ");

export const RENDER_DESCRIPTION = [
  "Show an HTML page to the reader inline in the thread, above your reply, in a sandboxed frame.",
  "Use it when a chart, table, diagram, timeline or small interactive view explains better than prose. Preview the page with html_preview first.",
  "After html_render, do not restate what the page shows: say in a sentence or two what it is and what to look at.",
  "Scripts and forms run inside the frame, which cannot reach Cairn or the reader's session. Links open in a new tab, and clicking an image opens it full size.",
  PAGE_RULES,
  LAYOUT_GUIDE,
  THEME_GUIDE,
].join(" ");

const imageFolderOf = (scope: ToolCallScope): Option.Option<string> =>
  confinedToProject(scope) ? Option.none() : Option.some(scope.cwd);

export const pageNetworkOf = (scope: ToolCallScope): PageNetwork =>
  isReadOnlyMode(scope.mode) ? "none" : "public";

const json = JSON.stringify;

const previewText = (
  args: PreviewArgs,
  capture: Effect.Success<ReturnType<HtmlRender["Service"]["preview"]>>
): string => {
  const shown =
    capture.capturedHeight < capture.contentHeight
      ? `The screenshot shows the top ${String(capture.capturedHeight)}px.`
      : "The screenshot shows the whole page.";
  const consoleLines =
    capture.consoleMessages.length === 0
      ? ["Console: empty."]
      : [
          "Console:",
          ...capture.consoleMessages.map(
            (message) => `[${message.level}] ${message.text}`
          ),
        ];

  return [
    `Rendered at ${String(capture.width)}px wide in ${args.appearance ?? "dark"} mode. Content height: ${String(capture.contentHeight)}px. ${shown}`,
    ...consoleLines,
  ].join("\n");
};

const failureResult = (
  exit: Exit.Exit<ToolExecutionResult, HtmlRenderError>
): ToolExecutionResult =>
  Exit.match(exit, {
    onSuccess: (result) => result,
    onFailure: (cause) =>
      errorResult(
        Option.match(Cause.findErrorOption(cause), {
          onNone: () =>
            Cause.hasInterruptsOnly(cause)
              ? "The tool call was stopped before it finished."
              : Cause.pretty(cause),
          onSome: (failure) => failure.message,
        })
      ),
  });

const registration = <A>(
  name: string,
  description: string,
  parameters: Schema.Codec<A, unknown>,
  replay: "safe" | "unsafe",
  run: (
    args: A,
    scope: ToolCallScope
  ) => Effect.Effect<ToolExecutionResult, HtmlRenderError>,
  runner: DurableRunner
): ToolRegistration => {
  const decode = toolArgumentsDecoder(name, parameters);

  return {
    name,
    description,
    parameters: toolParameters(parameters),
    replay,
    execute: async (
      args: unknown,
      api: ToolExecutionApi,
      context: ChordContext
    ) => {
      const decoded = decode(args);

      if (Result.isFailure(decoded)) {
        return errorResult(decoded.failure.message);
      }

      const scope = await toolScopeOf(api, context);

      if (Option.isNone(scope)) {
        return errorResult(
          `${name} has no working directory for this thread, so it cannot run.`
        );
      }

      return failureResult(
        await runner.exit(run(decoded.success, scope.value), context)
      );
    },
  };
};

export class HtmlRenderTools extends Context.Service<
  HtmlRenderTools,
  { readonly extension: Extension }
>()("cairn/harness/tools/HtmlRenderTools") {
  static readonly layerNoDeps = Layer.effect(
    HtmlRenderTools,
    Effect.gen(function* () {
      const html = yield* HtmlRender;
      const runner = yield* durableRunner;

      const preview = registration(
        HTML_PREVIEW_TOOL,
        PREVIEW_DESCRIPTION,
        PreviewArgs,
        "safe",
        (args, scope) =>
          Effect.map(
            html.preview({
              html: args.html,
              imageFolder: imageFolderOf(scope),
              network: pageNetworkOf(scope),
              width: Option.fromUndefinedOr(args.width),
              appearance: Option.fromUndefinedOr(args.appearance),
            }),
            (capture): ToolExecutionResult => ({
              output: [
                { type: "text", text: previewText(args, capture) },
                { type: "image", mimeType: "image/png", data: capture.png },
              ],
            })
          ),
        runner
      );

      const render = registration(
        HTML_RENDER_TOOL,
        RENDER_DESCRIPTION,
        RenderArgs,
        "unsafe",
        (args, scope) =>
          Effect.gen(function* () {
            if (Option.isNone(scope.threadId)) {
              return errorResult(
                "html_render shows a page in a thread, and this conversation has none."
              );
            }

            const published = yield* html.publish({
              html: args.html,
              imageFolder: imageFolderOf(scope),
              network: pageNetworkOf(scope),
              title: args.title,
              height: args.height,
              threadId: scope.threadId.value,
              callId: scope.callId,
            });
            const { ref } = published;
            const unmeasured = Option.match(published.measureFailure, {
              onNone: () => [],
              onSome: (reason) => [
                `It was not measured in a browser (${reason}), so the frame opens at height ${String(published.ref.height)} and then fits the page.`,
              ],
            });

            return {
              output: [
                {
                  type: "text",
                  text: [
                    `Shown to the reader above your reply as ${json(published.ref.title)}.`,
                    ...unmeasured,
                    "Do not restate the page; say briefly what it shows or what to look at.",
                  ].join(" "),
                },
              ],
              details: {
                htmlRender: {
                  attachmentId: ref.attachmentId,
                  title: ref.title,
                  height: ref.height,
                  heights: ref.heights.map(([width, height]) => [
                    width,
                    height,
                  ]),
                },
              },
            } satisfies ToolExecutionResult;
          }),
        runner
      );

      return HtmlRenderTools.of({
        extension: defineExtension({
          name: HTML_RENDER_EXTENSION,
          tools: [preview, render],
        }),
      });
    })
  );
}
