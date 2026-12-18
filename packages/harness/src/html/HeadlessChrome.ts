import path from "node:path";

import {
  Context,
  Deferred,
  Effect,
  Fiber,
  FiberSet,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { NO_ADDRESS, PublicAddress, publicProxy } from "./PublicProxy.ts";
import type { AddressOf, PageNetwork } from "./PublicProxy.ts";

export const BrowserFailure = Schema.Literals([
  "unavailable",
  "launch",
  "sandbox",
  "exited",
  "protocol",
  "page",
  "timeout",
]);

export type BrowserFailure = typeof BrowserFailure.Type;

export class HtmlBrowserError extends Schema.TaggedError<HtmlBrowserError>()(
  "HtmlBrowserError",
  {
    message: Schema.String,
    reason: BrowserFailure,
    cause: Schema.Defect(),
  }
) {}

export const ConsoleLevel = Schema.Literals([
  "log",
  "info",
  "warning",
  "error",
]);

export type ConsoleLevel = typeof ConsoleLevel.Type;

export interface ConsoleMessage {
  readonly level: ConsoleLevel;
  readonly text: string;
}

export interface PageCapture {
  readonly png: string;
  readonly contentHeight: number;
  readonly capturedHeight: number;
  readonly consoleMessages: ReadonlyArray<ConsoleMessage>;
}

export interface PageToCapture {
  readonly html: string;
  readonly width: number;
  readonly fragment: string;
  readonly network: PageNetwork;
}

export interface PageToMeasure {
  readonly html: string;
  readonly widths: ReadonlyArray<number>;
  readonly fragment: string;
  readonly network: PageNetwork;
}

export class ChromiumPath extends Context.Reference<Option.Option<string>>(
  "cairn/harness/html/HeadlessChrome/ChromiumPath",
  { defaultValue: () => Option.none() }
) {}

export const CHROMIUM_CANDIDATES: ReadonlyArray<string> = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
];

export const MAX_CONCURRENT_BROWSERS = 2;

export const MAX_CONSOLE_MESSAGES = 20;

export const MAX_CONSOLE_TEXT_CHARS = 500;

export const MAX_CAPTURE_HEIGHT = 4000;

export const CAPTURE_LIMIT = "20 seconds";

export const MEASURE_LIMIT = "15 seconds";

const VIEWPORT_HEIGHT = 800;

const MEASURE_CONCURRENCY = 3;

const PAGE_ORIGIN = "http://cairn-page.localhost";

const PAGE_URL = `${PAGE_ORIGIN}/page.html`;

const PAGE_NAME = "page.html";

const STDERR_TAIL_CHARS = 2048;

const encoder = new TextEncoder();

const CdpMessage = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(Schema.Finite),
    method: Schema.optionalKey(Schema.String),
    sessionId: Schema.optionalKey(Schema.String),
    params: Schema.optionalKey(Schema.Unknown),
    result: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
  })
);

type CdpMessage = typeof CdpMessage.Type;

const decodeCdpMessage = Schema.decodeUnknownOption(CdpMessage);

const RemoteObject = Schema.Struct({
  type: Schema.String,
  value: Schema.optionalKey(Schema.Unknown),
  description: Schema.optionalKey(Schema.String),
});

const decodeConsoleCalled = Schema.decodeUnknownOption(
  Schema.Struct({ type: Schema.String, args: Schema.Array(RemoteObject) })
);

const decodeExceptionThrown = Schema.decodeUnknownOption(
  Schema.Struct({
    exceptionDetails: Schema.Struct({
      text: Schema.String,
      exception: Schema.optionalKey(RemoteObject),
    }),
  })
);

const decodeLogEntry = Schema.decodeUnknownOption(
  Schema.Struct({
    entry: Schema.Struct({
      level: Schema.String,
      text: Schema.String,
      url: Schema.optionalKey(Schema.String),
    }),
  })
);

const decodeRequestPaused = Schema.decodeUnknownOption(
  Schema.Struct({
    requestId: Schema.String,
    request: Schema.Struct({ url: Schema.String }),
    frameId: Schema.optionalKey(Schema.String),
    resourceType: Schema.optionalKey(Schema.String),
  })
);

const Ignored = Schema.Unknown;

const Target = Schema.Struct({ targetId: Schema.String });

const Session = Schema.Struct({ sessionId: Schema.String });

const Navigation = Schema.Struct({
  errorText: Schema.optionalKey(Schema.String),
});

const Evaluated = Schema.Struct({
  result: Schema.Struct({ value: Schema.Finite }),
});

const Screenshot = Schema.Struct({ data: Schema.String });

const CONSOLE_LEVELS: Readonly<Record<string, ConsoleLevel>> = {
  log: "log",
  debug: "log",
  dir: "log",
  dirxml: "log",
  table: "log",
  trace: "log",
  info: "info",
  warning: "warning",
  error: "error",
  assert: "error",
};

const remoteText = (value: typeof RemoteObject.Type): string => {
  if (Predicate.isString(value.value)) {
    return value.value;
  }

  if (value.description !== undefined) {
    return value.description;
  }

  return value.value === undefined ? value.type : JSON.stringify(value.value);
};

const consoleMessageOf = (
  method: string,
  params: unknown
): Option.Option<ConsoleMessage> => {
  if (method === "Runtime.consoleAPICalled") {
    return Option.flatMap(decodeConsoleCalled(params), (event) =>
      Option.map(
        Option.fromUndefinedOr(CONSOLE_LEVELS[event.type]),
        (level) => ({
          level,
          text: event.args.map(remoteText).join(" "),
        })
      )
    );
  }

  if (method === "Runtime.exceptionThrown") {
    return Option.map(
      decodeExceptionThrown(params),
      ({ exceptionDetails }) => ({
        level: "error",
        text: exceptionDetails.exception?.description ?? exceptionDetails.text,
      })
    );
  }

  if (method === "Log.entryAdded") {
    return Option.flatMap(decodeLogEntry(params), ({ entry }) =>
      entry.level === "error" || entry.level === "warning"
        ? Option.some({
            level: entry.level,
            text:
              entry.url === undefined
                ? entry.text
                : `${entry.text} ${entry.url}`,
          })
        : Option.none()
    );
  }

  return Option.none();
};

const SETTLE_EXPRESSION =
  "document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))";

const MEASURE_EXPRESSION =
  "(() => { const root = document.documentElement; return root.scrollHeight > root.clientHeight ? root.scrollHeight : root.getBoundingClientRect().height; })()";

const NO_WEBRTC =
  "delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;";

const browserError = (
  reason: BrowserFailure,
  message: string,
  cause?: unknown
) => new HtmlBrowserError({ message, reason, cause });

const pageBody = (html: string): Uint8Array =>
  Buffer.from(Buffer.from(html, "utf-8").toString("base64"), "latin1");

const SANDBOX_REFUSAL = /sandbox/iu;

const NO_NAME_RESOLUTION = "--host-resolver-rules=MAP * ~NOTFOUND";

const argumentsOf = (
  proxyPort: number,
  sandboxed: boolean,
  profile: string,
  network: PageNetwork
): ReadonlyArray<string> => [
  "--headless=new",
  "--remote-debugging-pipe",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-gpu",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--hide-scrollbars",
  "--mute-audio",
  "--block-new-web-contents",
  `--proxy-server=socks5://127.0.0.1:${String(proxyPort)}`,
  "--proxy-bypass-list=<-loopback>",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  ...(network === "public" ? [] : [NO_NAME_RESOLUTION]),
  ...(sandboxed ? [] : ["--no-sandbox"]),
  `--user-data-dir=${profile}`,
  "about:blank",
];

interface PageState {
  readonly mainFrameId: string;
  body: Option.Option<Uint8Array>;
  loaded: Option.Option<Deferred.Deferred<boolean, HtmlBrowserError>>;
  readonly consoleMessages: Array<ConsoleMessage>;
  omitted: number;
}

interface Pending {
  readonly method: string;
  readonly reply: Deferred.Deferred<unknown, HtmlBrowserError>;
}

const launchBrowser = Effect.fnUntraced(function* (
  executable: string,
  sandboxed: boolean,
  profile: string,
  network: PageNetwork,
  publicAddress: AddressOf
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const proxyPort = yield* publicProxy(
    network === "public" ? publicAddress : NO_ADDRESS
  ).pipe(
    Effect.mapError((cause) => browserError("launch", cause.message, cause))
  );
  const outgoing = yield* Queue.unbounded<Uint8Array>();
  const child = yield* spawner
    .spawn(
      ChildProcess.make(
        executable,
        argumentsOf(proxyPort, sandboxed, profile, network),
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "pipe",
          forceKillAfter: "2 seconds",
          additionalFds: {
            fd3: { type: "input", stream: Stream.fromQueue(outgoing) },
            fd4: { type: "output" },
          },
        }
      )
    )
    .pipe(
      Effect.mapError((cause) =>
        browserError(
          "launch",
          `Chromium at ${executable} could not start: ${cause.message}. Check the path, or set CAIRN_CHROMIUM_PATH to a working browser.`,
          cause
        )
      )
    );

  let stderrTail = "";
  const stderrReader = yield* child.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
      })
    ),
    Effect.ignore,
    Effect.forkScoped
  );

  const pending = new Map<number, Pending>();
  const pages = new Map<string, PageState>();
  let disconnected = Option.none<HtmlBrowserError>();
  let nextId = 0;

  const post = (
    method: string,
    params: Readonly<Record<string, unknown>>,
    sessionId: string
  ) => {
    nextId += 1;

    return Queue.offer(
      outgoing,
      encoder.encode(
        `${JSON.stringify({ id: nextId, method, params, sessionId })}\0`
      )
    );
  };

  const fulfillPage = (
    sessionId: string,
    requestId: string,
    body: Uint8Array
  ) => {
    nextId += 1;

    return Queue.offerAll(outgoing, [
      encoder.encode(
        `{"id":${String(nextId)},"sessionId":${JSON.stringify(sessionId)},"method":"Fetch.fulfillRequest","params":{"requestId":${JSON.stringify(requestId)},"responseCode":200,"responseHeaders":[{"name":"Content-Type","value":"text/html; charset=utf-8"}],"body":"`
      ),
      body,
      encoder.encode('"}}\0'),
    ]);
  };

  const answerPaused = (sessionId: string, page: PageState, params: unknown) =>
    Option.match(decodeRequestPaused(params), {
      onNone: () => Effect.void,
      onSome: (paused) => {
        const [url = ""] = paused.request.url.split("#", 1);

        if (url === PAGE_URL && Option.isSome(page.body)) {
          return Effect.asVoid(
            fulfillPage(sessionId, paused.requestId, page.body.value)
          );
        }

        const otherSiteFrame =
          network === "public" &&
          paused.resourceType === "Document" &&
          paused.frameId !== page.mainFrameId &&
          !url.startsWith(`${PAGE_ORIGIN}/`);

        return Effect.asVoid(
          otherSiteFrame
            ? post(
                "Fetch.continueRequest",
                { requestId: paused.requestId },
                sessionId
              )
            : post(
                "Fetch.failRequest",
                { requestId: paused.requestId, errorReason: "AccessDenied" },
                sessionId
              )
        );
      },
    });

  const recordConsole = (page: PageState, method: string, params: unknown) => {
    Option.match(consoleMessageOf(method, params), {
      onNone: () => {},
      onSome: (shown) => {
        if (page.consoleMessages.length >= MAX_CONSOLE_MESSAGES) {
          page.omitted += 1;

          return;
        }

        const named = shown.text.replaceAll(PAGE_URL, PAGE_NAME);

        page.consoleMessages.push({
          level: shown.level,
          text:
            named.length > MAX_CONSOLE_TEXT_CHARS
              ? `${named.slice(0, MAX_CONSOLE_TEXT_CHARS)}…`
              : named,
        });
      },
    });
  };

  const reply = (message: CdpMessage, id: number) => {
    const waiter = pending.get(id);

    pending.delete(id);

    if (waiter === undefined) {
      return Effect.void;
    }

    return Effect.asVoid(
      message.error === undefined
        ? Deferred.succeed(waiter.reply, message.result)
        : Deferred.fail(
            waiter.reply,
            browserError(
              "protocol",
              `Chromium refused ${waiter.method}: ${message.error.message}.`
            )
          )
    );
  };

  const receive = (raw: string): Effect.Effect<void> => {
    const decoded = decodeCdpMessage(raw);

    if (Option.isNone(decoded)) {
      return Effect.void;
    }

    const message = decoded.value;

    if (message.id !== undefined) {
      return reply(message, message.id);
    }

    const page =
      message.sessionId === undefined
        ? undefined
        : pages.get(message.sessionId);

    if (
      message.sessionId === undefined ||
      page === undefined ||
      message.method === undefined
    ) {
      return Effect.void;
    }

    if (message.method === "Page.loadEventFired") {
      return Option.match(page.loaded, {
        onNone: () => Effect.void,
        onSome: (loaded) => Effect.asVoid(Deferred.succeed(loaded, true)),
      });
    }

    if (message.method === "Fetch.requestPaused") {
      return answerPaused(message.sessionId, page, message.params);
    }

    recordConsole(page, message.method, message.params);

    return Effect.void;
  };

  const disconnect = Effect.gen(function* () {
    yield* Fiber.await(stderrReader).pipe(
      Effect.timeout("1 second"),
      Effect.ignore
    );

    const refusal = SANDBOX_REFUSAL.test(stderrTail);
    const error = browserError(
      sandboxed && refusal ? "sandbox" : "exited",
      `Chromium exited while rendering the page${stderrTail.trim() === "" ? "" : `: ${stderrTail.trim().split("\n").slice(-3).join(" ")}`}. Retry the call; if it keeps failing, check the browser at ${executable}.`
    );

    disconnected = Option.some(error);

    const waiters = [...pending.values()];

    pending.clear();

    yield* Effect.forEach(
      waiters,
      ({ reply: waiter }) => Deferred.fail(waiter, error),
      {
        discard: true,
      }
    );
    yield* Effect.forEach(
      pages.values(),
      (page) =>
        Option.match(page.loaded, {
          onNone: () => Effect.void,
          onSome: (loaded) => Effect.asVoid(Deferred.fail(loaded, error)),
        }),
      { discard: true }
    );
  });

  let partial: Array<string> = [];

  yield* child.getOutputFd(4).pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) => {
      const complete: Array<string> = [];
      let start = 0;

      for (
        let end = chunk.indexOf("\0");
        end !== -1;
        end = chunk.indexOf("\0", start)
      ) {
        partial.push(chunk.slice(start, end));
        complete.push(partial.join(""));
        partial = [];
        start = end + 1;
      }

      if (start < chunk.length) {
        partial.push(chunk.slice(start));
      }

      return Effect.forEach(complete, receive, { discard: true });
    }),
    Effect.ignore,
    Effect.andThen(disconnect),
    Effect.forkScoped
  );

  const send = <A>(
    method: string,
    params: Readonly<Record<string, unknown>>,
    result: Schema.Decoder<A>,
    sessionId: Option.Option<string> = Option.none()
  ): Effect.Effect<A, HtmlBrowserError> =>
    Effect.gen(function* () {
      if (Option.isSome(disconnected)) {
        return yield* disconnected.value;
      }

      nextId += 1;

      const id = nextId;
      const waiter = yield* Deferred.make<unknown, HtmlBrowserError>();

      pending.set(id, { method, reply: waiter });

      const message = Option.match(sessionId, {
        onNone: () => ({ id, method, params }),
        onSome: (session) => ({ id, method, params, sessionId: session }),
      });

      yield* Queue.offer(
        outgoing,
        encoder.encode(`${JSON.stringify(message)}\0`)
      );

      const answer = yield* Deferred.await(waiter);

      return yield* Schema.decodeUnknownEffect(result)(answer).pipe(
        Effect.mapError((cause) =>
          browserError(
            "protocol",
            `Chromium answered ${method} with an unexpected result.`,
            cause
          )
        )
      );
    });

  const openPage = Effect.fnUntraced(function* (width: number) {
    const { targetId } = yield* send(
      "Target.createTarget",
      { url: "about:blank" },
      Target
    );
    const { sessionId } = yield* send(
      "Target.attachToTarget",
      { targetId, flatten: true },
      Session
    );
    const session = Option.some(sessionId);
    const state: PageState = {
      mainFrameId: targetId,
      body: Option.none(),
      loaded: Option.none(),
      consoleMessages: [],
      omitted: 0,
    };

    pages.set(sessionId, state);
    yield* send("Page.enable", {}, Ignored, session);
    yield* send("Runtime.enable", {}, Ignored, session);
    yield* send("Log.enable", {}, Ignored, session);
    yield* send(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: NO_WEBRTC, runImmediately: true },
      Ignored,
      session
    );
    yield* send(
      "Fetch.enable",
      {
        patterns: [
          { urlPattern: `${PAGE_ORIGIN}/*` },
          { urlPattern: "*", resourceType: "Document" },
        ],
      },
      Ignored,
      session
    );
    yield* send(
      "Emulation.setDeviceMetricsOverride",
      { width, height: VIEWPORT_HEIGHT, deviceScaleFactor: 1, mobile: false },
      Ignored,
      session
    );

    const load = Effect.fnUntraced(function* (
      body: Uint8Array,
      fragment: string
    ) {
      const loaded = yield* Deferred.make<boolean, HtmlBrowserError>();

      state.body = Option.some(body);
      state.loaded = Option.some(loaded);

      const navigation = yield* send(
        "Page.navigate",
        { url: `${PAGE_URL}${fragment}` },
        Navigation,
        session
      );

      if (navigation.errorText !== undefined) {
        return yield* browserError(
          "page",
          `Chromium could not open the page: ${navigation.errorText}.`
        );
      }

      yield* Deferred.await(loaded);
      yield* send(
        "Runtime.evaluate",
        { expression: SETTLE_EXPRESSION, awaitPromise: true },
        Ignored,
        session
      );

      const measured = yield* send(
        "Runtime.evaluate",
        { expression: MEASURE_EXPRESSION, returnByValue: true },
        Evaluated,
        session
      );

      return Math.max(0, Math.ceil(measured.result.value));
    });

    const screenshot = (height: number) =>
      Effect.map(
        send(
          "Page.captureScreenshot",
          {
            format: "png",
            captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height, scale: 1 },
          },
          Screenshot,
          session
        ),
        ({ data }) => data
      );

    const consoleMessages = (): ReadonlyArray<ConsoleMessage> =>
      state.omitted === 0
        ? [...state.consoleMessages]
        : [
            ...state.consoleMessages,
            {
              level: "warning",
              text: `${String(state.omitted)} more console messages were left out.`,
            },
          ];

    const close = send("Target.closeTarget", { targetId }, Ignored).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          pages.delete(sessionId);
        })
      ),
      Effect.ignore
    );

    return { load, screenshot, consoleMessages, close };
  });

  return { openPage };
});

type Browser = Effect.Success<ReturnType<typeof launchBrowser>>;

const unavailable = (configured: Option.Option<string>) =>
  browserError(
    "unavailable",
    Option.match(configured, {
      onNone: () =>
        `No Chromium was found on the brain's host (looked for ${CHROMIUM_CANDIDATES.join(", ")}). Install Chromium, or set CAIRN_CHROMIUM_PATH to a Chromium or Chrome binary.`,
      onSome: (configuredPath) =>
        `CAIRN_CHROMIUM_PATH names ${configuredPath}, which does not exist. Point it at a Chromium or Chrome binary.`,
    })
  );

export class HtmlBrowser extends Context.Service<
  HtmlBrowser,
  {
    readonly executable: Effect.Effect<Option.Option<string>>;
    capture(page: PageToCapture): Effect.Effect<PageCapture, HtmlBrowserError>;
    measure(
      page: PageToMeasure
    ): Effect.Effect<
      ReadonlyArray<readonly [number, number]>,
      HtmlBrowserError
    >;
  }
>()("cairn/harness/html/HeadlessChrome/HtmlBrowser") {
  static readonly layerNoDeps = Layer.effect(
    HtmlBrowser,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const configured = yield* ChromiumPath;
      const publicAddress = yield* PublicAddress;
      const permits = yield* Semaphore.make(MAX_CONCURRENT_BROWSERS);
      const running = yield* FiberSet.make();
      const sandboxRefused = yield* Ref.make(false);

      const executable = Effect.gen(function* () {
        const candidates = Option.match(configured, {
          onNone: () => CHROMIUM_CANDIDATES,
          onSome: (configuredPath) => [configuredPath],
        });

        for (const candidate of candidates) {
          if (
            yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))
          ) {
            return Option.some(candidate);
          }
        }

        return Option.none<string>();
      });

      const profile = Effect.acquireRelease(
        fs.makeTempDirectory({ prefix: "cairn-html-" }),
        (directory) =>
          fs.remove(directory, { recursive: true }).pipe(Effect.ignore)
      ).pipe(
        Effect.mapError((cause) =>
          browserError(
            "launch",
            "The brain could not create a temporary browser profile. Check that the temp directory is writable.",
            cause
          )
        )
      );

      const withBrowser = <A>(
        network: PageNetwork,
        use: (browser: Browser) => Effect.Effect<A, HtmlBrowserError>
      ): Effect.Effect<A, HtmlBrowserError> =>
        Effect.gen(function* () {
          const found = yield* executable;

          if (Option.isNone(found)) {
            return yield* unavailable(configured);
          }

          const attempt = (sandboxed: boolean) =>
            Effect.scoped(
              Effect.gen(function* () {
                const directory = yield* profile;
                const browser = yield* launchBrowser(
                  found.value,
                  sandboxed,
                  path.join(directory, "profile"),
                  network,
                  publicAddress
                );

                return yield* use(browser);
              })
            ).pipe(
              Effect.provideService(
                ChildProcessSpawner.ChildProcessSpawner,
                spawner
              )
            );

          const unsandboxed = yield* Ref.get(sandboxRefused);

          return yield* attempt(!unsandboxed).pipe(
            Effect.catchTag("HtmlBrowserError", (error) =>
              error.reason === "sandbox"
                ? Effect.gen(function* () {
                    yield* Ref.set(sandboxRefused, true);
                    yield* Effect.logWarning(
                      "chromium refused its sandbox; later renders run it with --no-sandbox"
                    ).pipe(
                      Effect.annotateLogs({ event: "html_render.sandbox_off" })
                    );

                    return yield* attempt(false);
                  })
                : Effect.fail(error)
            )
          );
        });

      const tracked = <A>(
        work: Effect.Effect<A, HtmlBrowserError>
      ): Effect.Effect<A, HtmlBrowserError> =>
        Effect.gen(function* () {
          const fiber = yield* FiberSet.run(
            running,
            permits.withPermits(1)(work)
          );

          return yield* Fiber.join(fiber).pipe(
            Effect.onInterrupt(() => Fiber.interrupt(fiber))
          );
        });

      const capture = Effect.fn("HtmlBrowser.capture")(function* (
        page: PageToCapture
      ) {
        return yield* tracked(
          withBrowser(page.network, (browser) =>
            Effect.gen(function* () {
              const opened = yield* browser.openPage(page.width);
              const contentHeight = yield* opened.load(
                pageBody(page.html),
                page.fragment
              );
              const capturedHeight = Math.max(
                1,
                Math.min(contentHeight, MAX_CAPTURE_HEIGHT)
              );
              const png = yield* opened.screenshot(capturedHeight);

              return {
                png,
                contentHeight,
                capturedHeight,
                consoleMessages: opened.consoleMessages(),
              } satisfies PageCapture;
            })
          ).pipe(
            Effect.timeoutOrElse({
              duration: CAPTURE_LIMIT,
              orElse: () =>
                Effect.fail(
                  browserError(
                    "timeout",
                    `The page did not finish loading within ${CAPTURE_LIMIT}. Check html_preview's console output for a script that never settles, or simplify the page.`
                  )
                ),
            })
          )
        );
      });

      const measure = Effect.fn("HtmlBrowser.measure")(function* (
        page: PageToMeasure
      ) {
        const body = pageBody(page.html);

        return yield* tracked(
          withBrowser(page.network, (browser) =>
            Effect.forEach(
              page.widths,
              (width) =>
                Effect.gen(function* () {
                  const opened = yield* browser.openPage(width);
                  const height = yield* opened
                    .load(body, page.fragment)
                    .pipe(Effect.ensuring(opened.close));

                  return [width, height] as const;
                }),
              { concurrency: MEASURE_CONCURRENCY }
            )
          ).pipe(
            Effect.timeoutOrElse({
              duration: MEASURE_LIMIT,
              orElse: () =>
                Effect.fail(
                  browserError(
                    "timeout",
                    `Measuring the page took longer than ${MEASURE_LIMIT}.`
                  )
                ),
            })
          )
        );
      });

      return HtmlBrowser.of({ executable, capture, measure });
    })
  );
}
