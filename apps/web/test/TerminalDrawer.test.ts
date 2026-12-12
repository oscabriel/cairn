import { ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import { PutInComposer } from "../src/domain/ComposerInbox.ts";
import {
  DrawerResize,
  TerminalDrawerMessage,
  TerminalDrawerNoDeps,
  TerminalToggle,
} from "../src/features/thread/terminal/TerminalDrawer.ts";
import type { TerminalDrawerProps } from "../src/features/thread/terminal/TerminalDrawer.ts";
import {
  DEFAULT_DRAWER_HEIGHT,
  REMEMBERED_DRAWERS,
  TerminalLayouts,
} from "../src/features/thread/terminal/TerminalLayouts.ts";
import {
  RequestTerminal,
  TerminalRequest,
  TerminalRequests,
  TypeInTerminal,
} from "../src/features/thread/terminal/TerminalRequests.ts";
import {
  ACK_EVERY,
  TerminalReport,
  terminalSession,
} from "../src/features/thread/terminal/TerminalSocket.ts";
import type { TerminalScreen } from "../src/features/thread/terminal/TerminalSocket.ts";
import {
  inputChunks,
  runnableCommand,
  TERMINAL_INPUT_MAX_LENGTH,
  TerminalClientFrame,
  terminalQuote,
} from "../src/features/thread/terminal/TerminalWire.ts";
import { XtermTerminal } from "../src/features/thread/terminal/XtermMount.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { ConnectionWake } from "../src/queries/ConnectionSupervisor.ts";
import { TICKET_PARAM } from "../src/queries/TicketWebSocket.ts";
import { REDIAL_BASE } from "../src/queries/TranscriptQuery.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import type { Dial, FakeSocket } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const drawerProps: TerminalDrawerProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  available: true,
  hasComposer: true,
  keys: "page",
};

const RECALL = `terminal-drawer-recall:${JSON.stringify(BRAIN_A)},${JSON.stringify(THREAD)}`;

const REQUESTS = `terminal-requests:${JSON.stringify(THREAD)}`;

const toggleKey = { key: "`", code: "Backquote", ctrl: true } as const;

const drawer = Locator.attr("data-slot", "terminal-drawer");

const tab = (name: string) => HtmlLocator.role("tab", { name });

const tabs = HtmlLocator.role("tab");

const screens = Locator.attr("data-slot", "terminal-screen");

const button = (name: string) => HtmlLocator.role("button", { name });

const screenOf = (terminalId: number) =>
  XtermTerminal({ brainId: BRAIN_A, threadId: THREAD, terminalId });

const restoredScene = (props: TerminalDrawerProps = drawerProps) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(TerminalDrawerNoDeps, props);

    return s.subscription(
      RECALL,
      TerminalDrawerMessage.Restored({ layout: Option.none() })
    );
  });

describe("the terminal drawer", () => {
  it.effect("opens with Mod+backtick, adds a tab, and hides again", () =>
    Effect.gen(function* () {
      const s = yield* restoredScene();

      s.expect(drawer)
        .toBeAbsent()
        .fireDocument("keydown", toggleKey)
        .expectDefaultPrevented()
        .expect(drawer)
        .toExist()
        .expect(drawer)
        .toHaveAttribute("class", /max-h-\[50dvh\]/u)
        .expect(tab("Terminal 1"))
        .toHaveAttribute("aria-selected", "true")
        .expectMount(screenOf(1))
        .expectMount(DrawerResize())
        .click(button("New terminal"))
        .expect(tabs)
        .toHaveCount(2)
        .expect(tab("Terminal 2"))
        .toHaveAttribute("aria-selected", "true")
        .expectMount(screenOf(2))
        .fireDocument("keydown", toggleKey)
        .expect(drawer)
        .toHaveAttribute("class", /(?:^|\s)hidden(?:\s|$)/u)
        .fireDocument("keydown", toggleKey)
        .expect(drawer)
        .toHaveAttribute("class", /^(?!.*(?:^|\s)hidden(?:\s|$))/u)
        .expect(tabs)
        .toHaveCount(2);
    })
  );

  it.effect("leaves Mod+backtick alone where it has no terminal", () =>
    Effect.gen(function* () {
      const s = yield* restoredScene({ ...drawerProps, keys: "off" });

      s.fireDocument("keydown", toggleKey)
        .expectIgnored()
        .expect(drawer)
        .toBeAbsent();
    })
  );

  it.effect("runs a command in the active terminal, opening one first", () =>
    Effect.gen(function* () {
      const s = yield* restoredScene();

      s.subscription(
        REQUESTS,
        TerminalDrawerMessage.GotRequest({
          request: TerminalRequest.Run({ command: "git status" }),
        })
      )
        .expect(tab("Terminal 1"))
        .toHaveAttribute("aria-selected", "true")
        .expectMount(screenOf(1))
        .expectMount(DrawerResize())
        .expectExact(
          TypeInTerminal.make({
            threadId: THREAD,
            terminalId: 1,
            text: "git status\r",
          })
        )
        .resolve(TypeInTerminal, Component.noop);
    })
  );

  it.effect(
    "starts a new terminal for a command when the active one ended",
    () =>
      Effect.gen(function* () {
        const s = yield* restoredScene();

        s.subscription(
          REQUESTS,
          TerminalDrawerMessage.GotRequest({ request: TerminalRequest.Open() })
        )
          .expectMount(DrawerResize())
          .mounted(
            screenOf(1),
            TerminalReport.Ended({ text: "The shell exited with code 0." })
          )
          .expect(Locator.attr("data-slot", "terminal-ended"))
          .toHaveText(/exited with code 0/u)
          .subscription(
            REQUESTS,
            TerminalDrawerMessage.GotRequest({
              request: TerminalRequest.Run({ command: "ls" }),
            })
          )
          .expect(tab("Terminal 2"))
          .toHaveAttribute("aria-selected", "true")
          .expectMount(screenOf(2))
          .expectExact(
            TypeInTerminal.make({
              threadId: THREAD,
              terminalId: 2,
              text: "ls\r",
            })
          )
          .resolve(TypeInTerminal, Component.noop);
      })
  );

  it.effect("adds a terminal selection to the chat as a fenced block", () =>
    Effect.gen(function* () {
      const s = yield* restoredScene();

      s.fireDocument("keydown", toggleKey)
        .expectMount(DrawerResize())
        .expect(button("Add to chat"))
        .toBeAbsent()
        .mounted(
          screenOf(1),
          TerminalReport.Selected({ text: "\r\nOn branch main\r\n" })
        )
        .click(button("Add to chat"))
        .expectExact(
          PutInComposer.make({
            scope: THREAD,
            insert: {
              text: "Terminal 1:\n\n```text\nOn branch main\n```",
              attachments: [],
              files: [],
              placement: "append",
            },
          })
        )
        .resolve(PutInComposer, Component.noop)
        .expect(button("Add to chat"))
        .toBeAbsent();
    })
  );

  it.effect("does not offer Add to chat on a thread with no composer", () =>
    Effect.gen(function* () {
      const s = yield* restoredScene({ ...drawerProps, hasComposer: false });

      s.fireDocument("keydown", toggleKey)
        .expectMount(DrawerResize())
        .mounted(screenOf(1), TerminalReport.Selected({ text: "main" }))
        .expect(button("Add to chat"))
        .toBeAbsent();
    })
  );

  it.effect("comes back as it was left, tabs and height", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TerminalDrawerNoDeps, drawerProps);

      s.subscription(
        RECALL,
        TerminalDrawerMessage.Restored({
          layout: Option.some({
            open: true,
            tabs: [1, 3],
            active: Option.some(3),
            height: 360,
          }),
        })
      )
        .expect(tabs)
        .toHaveCount(2)
        .expect(tab("Terminal 3"))
        .toHaveAttribute("aria-selected", "true")
        .expect(drawer)
        .toHaveAttribute("style", /height:\s*360px/u)
        .expectMount(DrawerResize())
        .expectMount(screenOf(1))
        .expectMount(screenOf(3));
    })
  );

  it.effect(
    "starts no terminal for a layout left hidden until the drawer opens, and keeps them once hidden again",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TerminalDrawerNoDeps, drawerProps);

        s.subscription(
          RECALL,
          TerminalDrawerMessage.Restored({
            layout: Option.some({
              open: false,
              tabs: [1, 2],
              active: Option.some(2),
              height: 300,
            }),
          })
        )
          .expect(drawer)
          .toBeAbsent()
          .expect(screens)
          .toHaveCount(0)
          .fireDocument("keydown", toggleKey)
          .expect(tab("Terminal 2"))
          .toHaveAttribute("aria-selected", "true")
          .expectMount(DrawerResize())
          .expectMount(screenOf(1))
          .expectMount(screenOf(2))
          .click(button("Hide terminal"))
          .expect(drawer)
          .toHaveAttribute("class", /(?:^|\s)hidden(?:\s|$)/u)
          .expect(screens)
          .toHaveCount(2);
      })
  );

  it.effect("says why a thread without a folder has no terminal", () =>
    Effect.gen(function* () {
      const s = yield* restoredScene({ ...drawerProps, available: false });

      s.subscription(
        REQUESTS,
        TerminalDrawerMessage.GotRequest({
          request: TerminalRequest.Run({ command: "ls" }),
        })
      )
        .expectMount(DrawerResize())
        .expect(Locator.inside(drawer, HtmlLocator.role("status")))
        .toHaveText(/no folder/u)
        .expectNone();
    })
  );
});

describe("the header's terminal toggle", () => {
  it.effect("asks the thread's drawer to show or hide", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TerminalToggle, { threadId: THREAD });

      s.click(button("Terminal"))
        .expectExact(
          RequestTerminal.make({
            threadId: THREAD,
            request: TerminalRequest.Toggle(),
          })
        )
        .resolve(RequestTerminal, Component.noop);
    })
  );
});

const REPLY =
  "Check the tree first:\n\n```bash\ngit status\n```\n\n```python\nprint(1)\n```";

const replyItems: ReadonlyArray<TranscriptItem> = [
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
        content: [{ type: "text", text: REPLY }],
      },
    ],
    data: null,
    truncated: false,
  },
];

const threadScene = (projectRoot: Option.Option<string>) =>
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
      projectRoot,
    });

    const loaded = s
      .loaded("detail", detailOf(threadRecord()))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar");

    return (
      Option.isSome(projectRoot) ? loaded.keepPending("checkpoints") : loaded
    )
      .loaded(
        "transcript",
        applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
          _tag: "Snapshot",
          window: { entriesOffset: 0, activeEntries: 1, items: replyItems },
        })
      )
      .expectMount(ObserveList({ id: "transcript-thread-garden" }));
  });

const runButton = button("Run in terminal");

describe("Run in terminal on a reply's shell block", () => {
  it.effect("asks the thread's drawer to run the command", () =>
    Effect.gen(function* () {
      const s = yield* threadScene(Option.some("/home/gardener/garden"));

      s.expect(runButton)
        .toHaveCount(1)
        .click(runButton)
        .expectExact(
          RequestTerminal.make({
            threadId: THREAD,
            request: TerminalRequest.Run({ command: "git status" }),
          })
        )
        .resolve(RequestTerminal, Component.noop);
    })
  );

  it.effect("is not offered on a thread with no folder", () =>
    Effect.gen(function* () {
      const s = yield* threadScene(Option.none());

      s.expect(runButton).toHaveCount(0);
    })
  );

  it.effect(
    "draws the drawer and the header's toggle only for a thread with a folder",
    () =>
      Effect.gen(function* () {
        const withFolder = yield* threadScene(
          Option.some("/home/gardener/garden")
        );
        const withoutFolder = yield* threadScene(Option.none());
        const shown = (view: typeof withFolder.view) => ({
          toggles: Scene.children(view, TerminalToggle).length,
          drawers: Scene.children(view, TerminalDrawerNoDeps).map(
            (child) => child.props
          ),
        });

        assert.deepStrictEqual(
          [shown(withFolder.view), shown(withoutFolder.view)],
          [
            {
              toggles: 1,
              drawers: [{ ...drawerProps, available: true }],
            },
            {
              toggles: 0,
              drawers: [{ ...drawerProps, available: false }],
            },
          ]
        );
      })
  );

  it("offers only complete one-line shell commands", () => {
    assert.deepStrictEqual(
      [
        runnableCommand(Option.some("bash"), "git status\n", false),
        runnableCommand(Option.some("Shell"), "  ls -la  ", false),
        runnableCommand(Option.some("bash"), "git status", true),
        runnableCommand(Option.some("python"), "print(1)", false),
        runnableCommand(Option.none(), "ls", false),
        runnableCommand(Option.some("sh"), "ls\nrm -rf build", false),
        runnableCommand(Option.some("sh"), "make \\", false),
        runnableCommand(Option.some("sh"), "echo ‮good", false),
        runnableCommand(Option.some("zsh"), "   ", false),
      ],
      [
        Option.some("git status"),
        Option.some("ls -la"),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
      ]
    );
  });
});

describe("terminal text", () => {
  it("splits long input under the brain's limit without breaking a surrogate pair", () => {
    const smile = "\u{1F600}";
    const long = `${"a".repeat(TERMINAL_INPUT_MAX_LENGTH - 1)}${smile}b`;
    const chunks = inputChunks(long);

    assert.deepStrictEqual(
      {
        sizes: chunks.map((chunk) => chunk.length),
        joined: chunks.join("") === long,
        second: chunks[1]?.startsWith(smile),
      },
      { sizes: [TERMINAL_INPUT_MAX_LENGTH - 1, 3], joined: true, second: true }
    );
  });

  it("fences a selection with a fence longer than any it holds", () => {
    assert.strictEqual(
      terminalQuote(2, "```\nx\n```"),
      "Terminal 2:\n\n````text\n```\nx\n```\n````"
    );
  });
});

describe(TerminalLayouts, () => {
  it.effect(
    "keeps each thread's drawer and forgets the oldest past the limit",
    () =>
      Effect.gen(function* () {
        const layouts = yield* TerminalLayouts;
        const layout = {
          open: true,
          tabs: [1, 2],
          active: Option.some(2),
          height: DEFAULT_DRAWER_HEIGHT,
        };

        yield* layouts.keep(BRAIN_A, THREAD, layout);

        for (let at = 0; at < REMEMBERED_DRAWERS; at += 1) {
          yield* layouts.keep(BRAIN_A, ThreadId.make(`thread-${String(at)}`), {
            ...layout,
            tabs: [1],
          });
        }

        assert.deepStrictEqual(
          {
            forgotten: yield* layouts.recall(BRAIN_A, THREAD),
            newest: yield* layouts.recall(
              BRAIN_A,
              ThreadId.make(`thread-${String(REMEMBERED_DRAWERS - 1)}`)
            ),
          },
          {
            forgotten: Option.none(),
            newest: Option.some({ ...layout, tabs: [1] }),
          }
        );
      }).pipe(Effect.provide(TerminalLayouts.layerTest))
  );
});

const decodeClientFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(TerminalClientFrame)
);

const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

const advance = (duration: Duration.Duration) =>
  Effect.andThen(TestClock.adjust(duration), settle);

interface Watched {
  readonly screen: TerminalScreen;
  readonly written: Array<string>;
  readonly resets: Array<string>;
  readonly notices: Array<string>;
  readonly typed: Queue.Queue<string>;
}

const watchedScreen = Effect.gen(function* () {
  const written: Array<string> = [];
  const resets: Array<string> = [];
  const notices: Array<string> = [];
  const typed = yield* Queue.unbounded<string>();
  const screen: TerminalScreen = {
    size: Effect.succeed({ cols: 80, rows: 24 }),
    reset: (scrollback) =>
      Effect.sync(() => {
        resets.push(scrollback);
      }),
    write: (data) =>
      Effect.sync(() => {
        written.push(data);
      }),
    notice: (text) =>
      Effect.sync(() => {
        notices.push(text);
      }),
    input: Stream.fromQueue(typed),
    resized: Stream.never,
    focused: Stream.never,
  };

  return { screen, written, resets, notices, typed } satisfies Watched;
});

const framesOf = (socket: FakeSocket) =>
  socket.sent.map((data) => decodeClientFrame(data));

interface Session {
  readonly dials: Queue.Queue<Dial>;
  readonly reports: Queue.Queue<TerminalReport>;
  readonly watched: Watched;
  readonly requests: TerminalRequests["Service"];
}

const session = <A, E>(body: (opened: Session) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const dials = yield* Queue.unbounded<Dial>();
    const reports = yield* Queue.unbounded<TerminalReport>();
    const watched = yield* watchedScreen;
    const target: BrainTarget = {
      baseUrl: urlOf(`http://${attic.host}`),
      token: Option.some(Redacted.make("attic-token")),
    };
    const layer = TerminalRequests.layer.pipe(
      Layer.provideMerge(
        Layer.succeed(
          BrainAccess,
          BrainAccess.of({
            targetOf: () => Effect.succeed(target),
            report: () => Effect.void,
          })
        )
      ),
      Layer.provideMerge(fakeBrainsLayer([attic], [], dials, true)),
      Layer.provideMerge(Layer.succeed(ConnectionWake, Stream.never))
    );

    return yield* Effect.gen(function* () {
      const requests = yield* TerminalRequests;

      yield* terminalSession(
        { brainId: BRAIN_A, threadId: THREAD, terminalId: 1 },
        watched.screen
      ).pipe(
        Stream.runForEach((report) => Queue.offer(reports, report)),
        Effect.forkScoped
      );

      return yield* body({ dials, reports, watched, requests });
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

const attach = (socket: FakeSocket, scrollback: string) =>
  Effect.andThen(
    Effect.sync(() => {
      socket.message({
        _tag: "Attached",
        terminalId: 1,
        cols: 80,
        rows: 24,
        scrollback,
      });
    }),
    settle
  );

describe(terminalSession, () => {
  it.effect(
    "dials the thread's terminal with a ticket, draws the scrollback and output, and acknowledges what it drew",
    () =>
      session(({ dials, reports, watched }) =>
        Effect.gen(function* () {
          const first = yield* Queue.take(dials);

          assert.deepStrictEqual(
            {
              path: first.url.pathname,
              protocol: first.url.protocol,
              cols: first.url.searchParams.get("cols"),
              rows: first.url.searchParams.get("rows"),
              ticket: first.url.searchParams.get(TICKET_PARAM),
            },
            {
              path: "/api/threads/thread-garden/terminals/1",
              protocol: "ws:",
              cols: "80",
              rows: "24",
              ticket: "attic-ticket-1",
            }
          );

          yield* attach(first.socket, "$ ls\r\nbeds\r\n");
          yield* Effect.sync(() => {
            first.socket.message({ _tag: "Output", data: "hello" });
            first.socket.message({ _tag: "Output", data: " world" });
          });
          yield* settle;
          yield* advance(ACK_EVERY);

          assert.deepStrictEqual(
            {
              resets: watched.resets,
              written: watched.written,
              frames: framesOf(first.socket),
              report: yield* Queue.take(reports),
            },
            {
              resets: ["$ ls\r\nbeds\r\n"],
              written: ["hello", " world"],
              frames: [{ _tag: "Ack", chars: 11 }],
              report: TerminalReport.Attached(),
            }
          );
        })
      )
  );

  it.effect(
    "sends what is typed and what Run in terminal types, split under the brain's limit",
    () =>
      session(({ dials, requests, watched }) =>
        Effect.gen(function* () {
          const first = yield* Queue.take(dials);

          yield* attach(first.socket, "");
          yield* Queue.offer(watched.typed, "l");
          yield* requests.type(THREAD, 1, "git status\r");
          yield* requests.type(THREAD, 2, "elsewhere\r");
          yield* settle;
          yield* Queue.offer(
            watched.typed,
            "x".repeat(TERMINAL_INPUT_MAX_LENGTH + 5)
          );
          yield* settle;

          assert.deepStrictEqual(
            framesOf(first.socket).map((frame) =>
              frame._tag === "Input" ? frame.data.length : frame._tag
            ),
            [1, 11, TERMINAL_INPUT_MAX_LENGTH, 5]
          );
          assert.deepStrictEqual(framesOf(first.socket)[1], {
            _tag: "Input",
            data: "git status\r",
          });
        })
      )
  );

  it.effect(
    "dials again at once for the scrollback when the brain says it lagged",
    () =>
      session(({ dials, watched }) =>
        Effect.gen(function* () {
          const first = yield* Queue.take(dials);

          yield* attach(first.socket, "one");
          yield* Effect.sync(() => {
            first.socket.close(4408, "lagging");
          });
          yield* settle;

          const second = yield* Queue.take(dials);

          yield* attach(second.socket, "one two");

          assert.deepStrictEqual(
            {
              ticket: second.url.searchParams.get(TICKET_PARAM),
              resets: watched.resets,
            },
            { ticket: "attic-ticket-2", resets: ["one", "one two"] }
          );
        })
      )
  );

  it.effect("ends when the shell exits and says so on the screen", () =>
    session(({ dials, reports, watched }) =>
      Effect.gen(function* () {
        const first = yield* Queue.take(dials);

        yield* attach(first.socket, "");
        yield* Effect.sync(() => {
          first.socket.message({ _tag: "Exited", exitCode: 0, signal: null });
        });
        yield* settle;

        assert.deepStrictEqual(
          {
            attached: yield* Queue.take(reports),
            ended: yield* Queue.take(reports),
            notices: watched.notices,
            dialed: yield* Queue.size(dials),
          },
          {
            attached: TerminalReport.Attached(),
            ended: TerminalReport.Ended({
              text: "The shell exited with code 0.",
            }),
            notices: ["The shell exited with code 0."],
            dialed: 0,
          }
        );
      })
    )
  );

  it.effect("stops dialing when the brain revokes the device", () =>
    session(({ dials, reports }) =>
      Effect.gen(function* () {
        const first = yield* Queue.take(dials);

        yield* attach(first.socket, "");
        yield* Effect.sync(() => {
          first.socket.close(4401, "revoked");
        });
        yield* advance(Duration.seconds(60));
        yield* Queue.take(reports);

        const failed = yield* Queue.take(reports);

        assert.deepStrictEqual(
          { tag: failed._tag, dialed: yield* Queue.size(dials) },
          { tag: "Failed", dialed: 0 }
        );
      })
    )
  );

  it.effect(
    "redials after the first delay again when a drop follows a healthy attach",
    () =>
      session(({ dials }) =>
        Effect.gen(function* () {
          const redialed: Array<boolean> = [];
          let next = Option.some(yield* Queue.take(dials));

          while (Option.isSome(next) && redialed.length < 3) {
            const { socket } = next.value;

            yield* attach(socket, "");
            yield* Effect.sync(() => {
              socket.drop();
            });
            yield* settle;
            yield* advance(REDIAL_BASE);
            next = yield* Queue.poll(dials);
            redialed.push(Option.isSome(next));
          }

          assert.deepStrictEqual(redialed, [true, true, true]);
        })
      )
  );

  it.effect("gives up on a terminal that never opens", () =>
    session(({ dials, reports }) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const dial = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            dial.socket.drop();
          });
          yield* advance(Duration.seconds(30));
        }

        const failed = yield* Queue.take(reports);

        assert.deepStrictEqual(
          { tag: failed._tag, dialed: yield* Queue.size(dials) },
          { tag: "Failed", dialed: 0 }
        );
      })
    )
  );
});
