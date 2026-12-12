import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { ClientSettings } from "../../../domain/ClientSettings.ts";
import type { Settings } from "../../../domain/ClientSettings.ts";
import { isApplePlatform, isKeyPressed } from "../../shell/ThreadKeys.ts";
import type { Rgb, GhosttyTheme } from "./ghostty/GhosttyCore.ts";
import { trackKeyboardLayout } from "./ghostty/GhosttyKeys.ts";
import { openGhosttySurface } from "./ghostty/GhosttySurface.ts";
import type { GhosttySurface, TerminalFont } from "./ghostty/GhosttySurface.ts";
import { TerminalReport, terminalSession } from "./TerminalSocket.ts";
import type { TerminalAttach, TerminalScreen } from "./TerminalSocket.ts";
import { TerminalNumber } from "./TerminalWire.ts";
import type { TerminalSize } from "./TerminalWire.ts";

const PALETTE_HEX = {
  light: [
    "#000000",
    "#cd3131",
    "#107c10",
    "#949800",
    "#0451a5",
    "#bc05bc",
    "#0598bc",
    "#555555",
    "#666666",
    "#cd3131",
    "#14ce14",
    "#b5ba00",
    "#0451a5",
    "#bc05bc",
    "#0598bc",
    "#a5a5a5",
  ],
  dark: [
    "#000000",
    "#cd3131",
    "#0dbc79",
    "#e5e510",
    "#2472c8",
    "#bc3fbc",
    "#11a8cd",
    "#e5e5e5",
    "#666666",
    "#f14c4c",
    "#23d18b",
    "#f5f543",
    "#3b8eea",
    "#d670d6",
    "#29b8db",
    "#e5e5e5",
  ],
} as const;

export const rgbOfHex = (hex: string): Rgb => {
  const value = Number.parseInt(hex.slice(1), 16);

  return {
    r: Math.floor(value / 65_536) % 256,
    g: Math.floor(value / 256) % 256,
    b: value % 256,
  };
};

export const TERMINAL_PALETTES = {
  light: PALETTE_HEX.light.map(rgbOfHex),
  dark: PALETTE_HEX.dark.map(rgbOfHex),
} as const;

const DARK_FALLBACK: GhosttyTheme = {
  background: { r: 14, g: 18, b: 24 },
  foreground: { r: 237, g: 241, b: 247 },
  cursor: { r: 180, g: 203, b: 255 },
  palette: TERMINAL_PALETTES.dark,
  selectionBackground: "rgba(180, 203, 255, 0.25)",
};

export const isDarkColor = (color: Rgb): boolean =>
  0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b < 128;

const resolvedRgb = (
  context: CanvasRenderingContext2D,
  color: string
): Option.Option<Rgb> => {
  if (color === "" || color === "transparent") {
    return Option.none();
  }

  context.clearRect(0, 0, 1, 1);
  context.fillStyle = "#000";
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);

  const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;

  return a === 0 ? Option.none() : Option.some({ r, g, b });
};

const cssColorOf = (probe: HTMLElement, variable: string): string => {
  probe.style.color = `var(${variable})`;

  return getComputedStyle(probe).color;
};

export const themeOf = (node: HTMLElement): GhosttyTheme => {
  const canvas = document.createElement("canvas");

  canvas.width = 1;
  canvas.height = 1;

  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (context === null) {
    return DARK_FALLBACK;
  }

  const probe = document.createElement("span");

  probe.hidden = true;
  node.append(probe);

  const colorOf = (variable: string) =>
    resolvedRgb(context, cssColorOf(probe, variable));
  const background = colorOf("--surface-sunken");
  const foreground = colorOf("--ink-1");
  const selection = cssColorOf(probe, "--select-3");

  probe.remove();

  const dark = Option.match(background, {
    onNone: () => true,
    onSome: isDarkColor,
  });
  const ink = Option.getOrElse(foreground, () => DARK_FALLBACK.foreground);

  return {
    background: Option.getOrElse(background, () => DARK_FALLBACK.background),
    foreground: ink,
    cursor: ink,
    palette: dark ? TERMINAL_PALETTES.dark : TERMINAL_PALETTES.light,
    selectionBackground:
      selection === "" ? DARK_FALLBACK.selectionBackground : selection,
  };
};

export const fontOf = (
  node: HTMLElement,
  settings: Settings
): TerminalFont => ({
  family: settings.terminalFontFamily,
  size: settings.terminalFontSize,
  appCodeFont:
    getComputedStyle(node).getPropertyValue("--font-code").trim() ||
    "ui-monospace, monospace",
});

const NOTICE_START = "\r\n\u001B[2m";

const NOTICE_END = "\u001B[0m\r\n";

const screenOf = (
  surface: GhosttySurface,
  node: HTMLElement,
  queues: {
    readonly input: Queue.Queue<string>;
    readonly replies: Queue.Queue<string>;
    readonly resized: Queue.Queue<Option.Option<TerminalSize>>;
  }
): TerminalScreen => ({
  size: Effect.sync(surface.measuredSize),
  reset: (attach: TerminalAttach) =>
    Effect.sync(() => {
      surface.setSharedGrid(Option.some(attach.grid));

      const restored = Option.exists(attach.snapshot, surface.restore);

      if (!restored) {
        surface.resetAndWrite(attach.scrollback);
      }

      return restored;
    }),
  write: (data) =>
    Effect.sync(() => {
      surface.write(data);
    }),
  grid: (size) =>
    Effect.sync(() => {
      surface.setSharedGrid(Option.some(size));
    }),
  notice: (text) =>
    Effect.sync(() => {
      surface.write(`${NOTICE_START}${text}${NOTICE_END}`);
    }),
  input: Stream.fromQueue(queues.input),
  replies: Stream.fromQueue(queues.replies),
  resized: Stream.fromQueue(queues.resized),
  focused: Stream.fromEventListener(node, "focusin"),
});

const themeChanges = (node: HTMLElement): Stream.Stream<GhosttyTheme> =>
  Stream.callback<GhosttyTheme>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new MutationObserver(() => {
          Queue.offerUnsafe(queue, themeOf(node));
        });

        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class", "data-theme", "style"],
        });

        return observer;
      }),
      (observer) =>
        Effect.sync(() => {
          observer.disconnect();
        })
    )
  );

const pressOf = (event: KeyboardEvent) => ({
  key: event.key,
  code: event.code,
  shift: event.shiftKey,
  ctrl: event.ctrlKey,
  alt: event.altKey,
  meta: event.metaKey,
});

const LINUX_DESKTOP = /^(?!.*Android).*Linux/u;

const openLink = (url: string): void => {
  globalThis.open(url, "_blank", "noopener,noreferrer");
};

export const UNLOADED_TEXT =
  "The terminal could not load. Reload the page to try again.";

export const GhosttyArgs = {
  brainId: BrainId,
  threadId: ThreadId,
  terminalId: TerminalNumber,
  run: Schema.Option(Schema.String),
};

export const GhosttyTerminal = Mount.makeStream(
  "GhosttyTerminal",
  { args: GhosttyArgs },
  (node: HTMLElement, first) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const settings = yield* ClientSettings;
        const current = yield* settings.get;
        const input = yield* Queue.unbounded<string>();
        const replies = yield* Queue.unbounded<string>();
        const resized = yield* Queue.unbounded<Option.Option<TerminalSize>>();
        const selections = yield* Queue.unbounded<TerminalReport>();
        const apple = isApplePlatform(navigator.userAgent);
        const surface = yield* Effect.acquireRelease(
          openGhosttySurface(node, {
            theme: themeOf(node),
            font: fontOf(node, current),
            apple,
            middleClickPaste: LINUX_DESKTOP.test(navigator.userAgent),
            onData: (data) => {
              Queue.offerUnsafe(input, data);
            },
            onReply: (data) => {
              Queue.offerUnsafe(replies, data);
            },
            onResize: (size) => {
              Queue.offerUnsafe(resized, size);
            },
            onSelectionChange: (text) => {
              Queue.offerUnsafe(selections, TerminalReport.Selected({ text }));
            },
            beforeKey: (event) =>
              !isKeyPressed("toggle-terminal", pressOf(event)),
            onLinkActivate: openLink,
          }),
          (opened) =>
            Effect.sync(() => {
              opened.dispose();
            })
        );

        yield* Effect.acquireRelease(
          Effect.sync(() =>
            trackKeyboardLayout(Reflect.get(navigator, "keyboard"), globalThis)
          ),
          (stop) => Effect.sync(stop)
        );
        yield* Effect.forkScoped(
          Stream.runForEach(themeChanges(node), (theme) =>
            Effect.sync(() => {
              surface.setTheme(theme);
            })
          )
        );
        yield* Effect.forkScoped(
          Stream.runForEach(settings.changes, (changed) =>
            Effect.sync(() => {
              surface.setFont(fontOf(node, changed));
            })
          )
        );

        return Stream.merge(
          terminalSession(
            {
              brainId: first.brainId,
              threadId: first.threadId,
              terminalId: first.terminalId,
            },
            screenOf(surface, node, { input, replies, resized }),
            first.run
          ),
          Stream.fromQueue(selections)
        );
      }).pipe(
        Effect.catchTag("GhosttyUnavailable", () =>
          Effect.succeed(
            Stream.make(TerminalReport.Failed({ text: UNLOADED_TEXT }))
          )
        )
      )
    )
);
