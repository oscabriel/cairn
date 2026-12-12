import { BrainId, ThreadId } from "@cairn/domain/Ids";
import type { FitAddon } from "@xterm/addon-fit";
import type { ITheme, Terminal } from "@xterm/xterm";
import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { TerminalReport, terminalSession } from "./TerminalSocket.ts";
import type { TerminalScreen } from "./TerminalSocket.ts";
import { TerminalNumber } from "./TerminalWire.ts";
import type { TerminalSize } from "./TerminalWire.ts";

export const TERMINAL_SCROLLBACK_LINES = 5000;

const FALLBACK_SIZE: TerminalSize = { cols: 120, rows: 30 };

const THEME_COLORS = {
  background: "--surface-sunken",
  foreground: "--ink-1",
  cursor: "--ink-1",
  cursorAccent: "--surface-sunken",
  selectionBackground: "--select-3",
} as const satisfies Partial<Record<keyof ITheme, string>>;

const resolvedColor = (probe: HTMLElement, variable: string): string => {
  probe.style.color = `var(${variable})`;

  return getComputedStyle(probe).color;
};

const themeOf = (node: HTMLElement): ITheme => {
  const probe = document.createElement("span");

  probe.hidden = true;
  node.append(probe);

  const theme: ITheme = Object.fromEntries(
    Object.entries(THEME_COLORS).map(([slot, variable]) => [
      slot,
      resolvedColor(probe, variable),
    ])
  );

  probe.remove();

  return theme;
};

const fontOf = (node: HTMLElement): string =>
  getComputedStyle(node).getPropertyValue("--font-code").trim() ||
  "ui-monospace, monospace";

const isToggleKey = (event: KeyboardEvent): boolean =>
  event.code === "Backquote" && event.ctrlKey !== event.metaKey;

const sizeOf = (terminal: Terminal): TerminalSize =>
  terminal.cols > 0 && terminal.rows > 0
    ? { cols: terminal.cols, rows: terminal.rows }
    : FALLBACK_SIZE;

const listened = <A>(
  subscribe: (emit: (value: A) => void) => { dispose(): void }
): Stream.Stream<A> =>
  Stream.callback<A>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        subscribe((value) => {
          Queue.offerUnsafe(queue, value);
        })
      ),
      (subscription) =>
        Effect.sync(() => {
          subscription.dispose();
        })
    )
  );

const written = (terminal: Terminal, data: string): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    terminal.write(data, () => {
      resume(Effect.succeed(true));
    });
  });

const screenOf = (terminal: Terminal, fit: FitAddon): TerminalScreen => ({
  size: Effect.sync(() => {
    fit.fit();

    return sizeOf(terminal);
  }),
  reset: (scrollback) =>
    Effect.andThen(
      Effect.sync(() => {
        terminal.reset();
      }),
      Effect.asVoid(written(terminal, scrollback))
    ),
  write: (data) => Effect.asVoid(written(terminal, data)),
  notice: (text) =>
    Effect.sync(() => {
      terminal.write(`\r\n\u001B[2m${text}\u001B[0m\r\n`);
    }),
  input: listened((emit) => terminal.onData(emit)),
  resized: listened((emit) => terminal.onResize(emit)),
  focused: listened<FocusEvent>((emit) => {
    const area = terminal.textarea;

    area?.addEventListener("focus", emit);

    return {
      dispose: () => {
        area?.removeEventListener("focus", emit);
      },
    };
  }),
});

const watchNode = (
  node: HTMLElement,
  terminal: Terminal,
  fit: FitAddon
): { dispose(): void } => {
  const resize = new ResizeObserver(() => {
    if (node.clientWidth > 0 && node.clientHeight > 0) {
      fit.fit();
    }
  });
  const theme = new MutationObserver(() => {
    terminal.options.theme = themeOf(node);
  });

  resize.observe(node);
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme"],
  });

  return {
    dispose: () => {
      resize.disconnect();
      theme.disconnect();
    },
  };
};

const selections = (terminal: Terminal): Stream.Stream<TerminalReport> =>
  listened<undefined>((emit) =>
    terminal.onSelectionChange(() => {
      emit(undefined);
    })
  ).pipe(
    Stream.map(() =>
      TerminalReport.Selected({
        text: terminal.hasSelection() ? terminal.getSelection() : "",
      })
    )
  );

class XtermUnavailable extends Schema.TaggedError<XtermUnavailable>()(
  "XtermUnavailable",
  { cause: Schema.Defect() }
) {}

const loadXterm = Effect.tryPromise({
  try: async () =>
    await Promise.all([
      import("@xterm/xterm"),
      import("@xterm/addon-fit"),
      import("@xterm/xterm/css/xterm.css"),
    ]),
  catch: (cause) => new XtermUnavailable({ cause }),
});

const UNLOADED_TEXT =
  "The terminal could not load. Reload the page to try again.";

export const XtermArgs = {
  brainId: BrainId,
  threadId: ThreadId,
  terminalId: TerminalNumber,
};

export const XtermTerminal = Mount.makeStream(
  "XtermTerminal",
  { args: XtermArgs },
  (node: HTMLElement, first) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const [xterm, addon] = yield* loadXterm;
        const { terminal, fit } = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const opened = new xterm.Terminal({
              cursorBlink: true,
              fontFamily: fontOf(node),
              fontSize: 13,
              scrollback: TERMINAL_SCROLLBACK_LINES,
              theme: themeOf(node),
            });
            const fitted = new addon.FitAddon();

            opened.loadAddon(fitted);
            opened.attachCustomKeyEventHandler((event) => !isToggleKey(event));
            opened.open(node);
            fitted.fit();

            return { terminal: opened, fit: fitted };
          }),
          (held) =>
            Effect.sync(() => {
              held.terminal.dispose();
            })
        );

        yield* Effect.acquireRelease(
          Effect.sync(() => watchNode(node, terminal, fit)),
          (watch) =>
            Effect.sync(() => {
              watch.dispose();
            })
        );

        return Stream.merge(
          terminalSession(
            {
              brainId: first.brainId,
              threadId: first.threadId,
              terminalId: first.terminalId,
            },
            screenOf(terminal, fit)
          ),
          selections(terminal)
        );
      }).pipe(
        Effect.catchTag("XtermUnavailable", () =>
          Effect.succeed(
            Stream.make(TerminalReport.Failed({ text: UNLOADED_TEXT }))
          )
        )
      )
    )
);
