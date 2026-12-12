import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  ArchiveThread,
  DeleteChildThread,
  RequestLaunch,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import { CurrentActor } from "@cairn/domain/Auth";
import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Logger,
  Option,
  Queue,
  References,
  Schema,
} from "effect";
import type { Scope } from "effect";

import { PairRequest } from "../src/auth/AuthGate.ts";
import { peerToken } from "../src/auth/Tokens.ts";
import { HeartbeatInterval } from "../src/routes/TranscriptRoutes.ts";
import { TerminalServerFrame } from "../src/terminal/TerminalFrames.ts";
import {
  ATTACHMENT_BACKLOG_CHARS,
  loginShellOf,
  TERMINAL_IDLE_TIMEOUT,
  TerminalBacklogLimit,
  TerminalIdleTimeout,
  TerminalShell,
  trimScrollback,
} from "../src/terminal/TerminalSessions.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  handshake,
  pairDevice,
  postJson,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const TERMINAL_LIMIT = testLimit(120_000);

const QUICK_ANSWER = testLimit(10_000);

const PEER_SECRET = "terminal-peer-secret-0123456789abcdef";

const PEER_BRAIN = "brain-terminal-peer";

const Ticket = Schema.Struct({ ticket: Schema.String });

const decodeFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(TerminalServerFrame)
);

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

interface Closed {
  readonly code: number;
  readonly reason: string;
}

interface TerminalSocket {
  readonly frames: Queue.Queue<TerminalServerFrame>;
  readonly seen: Array<TerminalServerFrame>;
  readonly closed: Deferred.Deferred<Closed>;
  readonly type: (data: string) => Effect.Effect<void>;
  readonly resize: (cols: number, rows: number) => Effect.Effect<void>;
  readonly ping: Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

type Acknowledging = "acknowledges" | "never acknowledges";

interface Settings {
  readonly idleTimeout: Duration.Duration;
  readonly heartbeat: Duration.Duration;
  readonly backlog: number;
}

const SETTINGS: Settings = {
  idleTimeout: TERMINAL_IDLE_TIMEOUT,
  heartbeat: Duration.hours(1),
  backlog: ATTACHMENT_BACKLOG_CHARS,
};

interface World {
  readonly brain: Brain;
  readonly token: string;
  readonly logs: Array<string>;
  readonly root: string;
  readonly threadId: ThreadId;
}

const openTerminal = (
  url: string,
  acknowledging: Acknowledging = "acknowledges"
): Effect.Effect<TerminalSocket, never, Scope.Scope> =>
  Effect.gen(function* () {
    const frames = yield* Queue.unbounded<TerminalServerFrame>();
    const closed = yield* Deferred.make<Closed>();
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => new WebSocket(url)),
      (opened) =>
        Effect.sync(() => {
          opened.close();
        })
    );
    const opened = yield* Effect.callback<boolean>((resume) => {
      socket.addEventListener("message", (event) => {
        Option.map(decodeFrame(String(event.data)), (frame) => {
          if (frame._tag === "Output" && acknowledging === "acknowledges") {
            socket.send(
              JSON.stringify({ _tag: "Ack", chars: frame.data.length })
            );
          }

          return Queue.offerUnsafe(frames, frame);
        });
      });
      socket.addEventListener("close", (event) => {
        Deferred.doneUnsafe(
          closed,
          Effect.succeed({ code: event.code, reason: event.reason })
        );
      });
      socket.addEventListener("open", () => {
        resume(Effect.succeed(true));
      });
      socket.addEventListener("error", () => {
        resume(Effect.succeed(false));
      });
    });

    expect(opened).toBeTruthy();

    const sendFrame = (frame: unknown) =>
      Effect.sync(() => {
        socket.send(JSON.stringify(frame));
      });

    return {
      frames,
      seen: [],
      closed,
      type: (data: string) => sendFrame({ _tag: "Input", data }),
      resize: (cols: number, rows: number) =>
        sendFrame({ _tag: "Resize", cols, rows }),
      ping: sendFrame({ _tag: "Ping" }),
      close: Effect.sync(() => {
        socket.close();
      }),
    };
  });

const textOf = (frames: ReadonlyArray<TerminalServerFrame>): string =>
  frames
    .map((frame) => {
      if (frame._tag === "Attached") {
        return frame.scrollback;
      }

      return frame._tag === "Output" ? frame.data : "";
    })
    .join("");

const framesUntil = (
  socket: TerminalSocket,
  what: string,
  done: (frames: ReadonlyArray<TerminalServerFrame>) => boolean
) =>
  eventually(
    what,
    Effect.map(Queue.takeAll(socket.frames), (batch) => {
      socket.seen.push(...batch);

      return [...socket.seen];
    }),
    done,
    QUICK_ANSWER
  );

const printed = (socket: TerminalSocket, what: string, text: string) =>
  framesUntil(socket, what, (frames) => textOf(frames).includes(text));

const ticketOf = Effect.fnUntraced(function* (brain: Brain, token: string) {
  const reply = yield* postJson(
    `${brain.server.baseUrl}/api/auth/ws-ticket`,
    {},
    bearer(token)
  );

  return (yield* Schema.decodeUnknownEffect(Ticket)(reply.body)).ticket;
});

const terminalPath = (
  brain: Brain,
  threadId: ThreadId,
  terminalId: number,
  query: string
) =>
  `${brain.server.wsUrl}/api/threads/${threadId}/terminals/${String(terminalId)}?${query}`;

const terminalAs = Effect.fnUntraced(function* (
  world: World,
  threadId: ThreadId,
  terminalId: number,
  size = "",
  acknowledging: Acknowledging = "acknowledges"
) {
  const ticket = yield* ticketOf(world.brain, world.token);

  return yield* openTerminal(
    terminalPath(world.brain, threadId, terminalId, `ticket=${ticket}${size}`),
    acknowledging
  );
});

const awaitAttached = (socket: TerminalSocket) =>
  framesUntil(socket, "the attached frame", (frames) => frames.length > 0);

const threadOf = (detail: ThreadDetail | null) =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const launchThread = Effect.fnUntraced(function* (
  brain: Brain,
  token: string,
  root: string,
  name: string
) {
  const ids = {
    projectId: ProjectId.make(`p-terminal-${name}`),
    threadId: ThreadId.make(`t-terminal-${name}`),
  };

  mkdirSync(root, { recursive: true });

  yield* withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: ids.projectId,
        title: Title.make(`Terminal ${name}`),
        root,
        isScratch: false,
      });
      yield* api.LaunchProjectThread(
        {
          threadId: ids.threadId,
          projectId: ids.projectId,
          launch: {
            title: Option.none(),
            model: Option.some(FAUX_MODEL),
            workspace: projectCheckout,
            modeCeiling: "full-access",
            permissions: { mode: "full-access", allow: [] },
            budget: NO_LIMIT_BUDGET,
          },
        },
        { consistency: "strong" }
      );

      return yield* eventually(
        "the thread to launch",
        api.ThreadDetailView.get(ids.threadId),
        (detail) => Option.exists(threadOf(detail), (thread) => thread.launched)
      );
    })
  );

  return ids.threadId;
});

const captureLogs = (logs: Array<string>) =>
  Logger.make((options) => {
    logs.push(
      JSON.stringify({
        message: options.message,
        annotations: options.fiber.getRef(References.CurrentLogAnnotations),
        cause: Cause.pretty(options.cause),
      })
    );
  });

const eventsIn = (logs: ReadonlyArray<string>): ReadonlyArray<string> =>
  logs.flatMap((line) => {
    const found = /"event":"(?<event>terminal_[a-z]+)"/u.exec(line);

    return found?.groups?.event === undefined ? [] : [found.groups.event];
  });

const withWorld = <A, E>(
  prefix: string,
  use: (world: World) => Effect.Effect<A, E, Scope.Scope>,
  settings: Settings = SETTINGS
) =>
  Effect.gen(function* () {
    const dir = yield* tempDir(prefix);
    const logs: Array<string> = [];
    const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") }).pipe(
      Effect.provideService(TerminalShell, { file: "/bin/sh", args: [] }),
      Effect.provideService(TerminalIdleTimeout, settings.idleTimeout),
      Effect.provideService(TerminalBacklogLimit, settings.backlog),
      Effect.provideService(HeartbeatInterval, settings.heartbeat),
      Effect.provideService(
        Logger.CurrentLoggers,
        new Set([captureLogs(logs)])
      ),
      Effect.provideService(References.MinimumLogLevel, "All")
    );

    yield* Effect.addFinalizer(() => brain.stop);

    const device = yield* pairDevice(brain, "Terminal laptop");
    const root = path.join(dir, "project");
    const threadId = yield* launchThread(brain, device.token, root, "main");

    return yield* use({ brain, token: device.token, logs, root, threadId });
  }).pipe(Effect.scoped);

describe("terminal sessions", () => {
  it.live(
    "runs a shell in the thread's folder and streams what it prints",
    () =>
      withWorld("cairn-terminal-echo-", (world) =>
        Effect.gen(function* () {
          const socket = yield* terminalAs(world, world.threadId, 1);
          const attached = yield* framesUntil(
            socket,
            "the attached frame",
            (frames) => frames.length > 0
          );

          yield* socket.type(`printf 'in:%s:\\n' "$PWD"\r`);
          yield* printed(socket, "the folder printed", `in:${world.root}:`);

          expect(attached[0]).toMatchObject({
            _tag: "Attached",
            terminalId: 1,
            cols: 120,
            rows: 30,
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "replays the scrollback to a socket that comes back, and only on its own thread's route",
    () =>
      withWorld("cairn-terminal-replay-", (world) =>
        Effect.gen(function* () {
          const other = yield* launchThread(
            world.brain,
            world.token,
            path.join(world.root, "..", "other"),
            "other"
          );
          const first = yield* terminalAs(world, world.threadId, 1);

          yield* first.type("printf 'mark%s\\n' er\r");
          yield* printed(first, "the marker printed", "marker");
          yield* first.close;
          yield* Deferred.await(first.closed);

          const again = yield* terminalAs(world, world.threadId, 1);
          const replayed = yield* framesUntil(
            again,
            "the replay",
            (frames) => frames.length > 0
          );
          const sibling = yield* terminalAs(world, world.threadId, 2);
          const elsewhere = yield* terminalAs(world, other, 1);
          const siblingAttached = yield* framesUntil(
            sibling,
            "the sibling's attached frame",
            (frames) => frames.length > 0
          );
          const elsewhereAttached = yield* framesUntil(
            elsewhere,
            "the other thread's attached frame",
            (frames) => frames.length > 0
          );

          yield* elsewhere.type(`printf 'in:%s:\\n' "$PWD"\r`);
          yield* printed(
            elsewhere,
            "the other thread's folder printed",
            `in:${path.join(world.root, "..", "other")}:`
          );

          expect({
            replayed: textOf(replayed).includes("marker"),
            sibling: textOf(siblingAttached).includes("marker"),
            elsewhere: textOf(elsewhereAttached).includes("marker"),
          }).toStrictEqual({
            replayed: true,
            sibling: false,
            elsewhere: false,
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "opens the pty at the asked size and passes a resize to it",
    () =>
      withWorld("cairn-terminal-resize-", (world) =>
        Effect.gen(function* () {
          const socket = yield* terminalAs(
            world,
            world.threadId,
            1,
            "&cols=100&rows=40"
          );

          yield* socket.type("stty size\r");
          yield* printed(socket, "the first size", "40 100");
          yield* socket.resize(132, 50);
          yield* socket.type("stty size\r");
          yield* printed(socket, "the new size", "50 132");

          expect(socket.seen[0]).toMatchObject({ cols: 100, rows: 40 });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "closes an archived thread's terminal and refuses to open another",
    () =>
      withWorld("cairn-terminal-archive-", (world) =>
        Effect.gen(function* () {
          const socket = yield* terminalAs(world, world.threadId, 1);

          yield* framesUntil(
            socket,
            "the attached frame",
            (frames) => frames.length > 0
          );
          yield* world.brain.access.run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              yield* threads.send(
                new ArchiveThread({ threadId: world.threadId })
              );
            })
          );

          const frames = yield* framesUntil(
            socket,
            "the closed frame",
            (seen) => seen.some((frame) => frame._tag === "Closed")
          );
          const closed = yield* Deferred.await(socket.closed);
          const ticket = yield* ticketOf(world.brain, world.token);
          const reopened = yield* handshake(
            terminalPath(world.brain, world.threadId, 1, `ticket=${ticket}`)
          );

          expect({
            last: frames.at(-1),
            closed,
            reopened,
            events: eventsIn(world.logs),
          }).toStrictEqual({
            last: { _tag: "Closed", reason: "archived" },
            closed: { code: 1000, reason: "archived" },
            reopened: 409,
            events: ["terminal_opened", "terminal_closed", "terminal_refused"],
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "closes a deleted thread's terminal",
    () =>
      withWorld("cairn-terminal-delete-", (world) =>
        Effect.gen(function* () {
          const socket = yield* terminalAs(world, world.threadId, 1);

          yield* framesUntil(
            socket,
            "the attached frame",
            (frames) => frames.length > 0
          );
          yield* world.brain.access.run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              yield* threads.send(
                new DeleteChildThread({ threadId: world.threadId })
              );
            })
          );

          const frames = yield* framesUntil(
            socket,
            "the closed frame",
            (seen) => seen.some((frame) => frame._tag === "Closed")
          );
          const closed = yield* Deferred.await(socket.closed);

          expect({ last: frames.at(-1), closed }).toStrictEqual({
            last: { _tag: "Closed", reason: "deleted" },
            closed: { code: 1000, reason: "deleted" },
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "refuses a socket with no ticket, a spent ticket, a peer brain's ticket and a terminal id out of range",
    () =>
      withWorld("cairn-terminal-refuse-", (world) =>
        Effect.gen(function* () {
          const url = (query: string, terminalId = 1) =>
            terminalPath(world.brain, world.threadId, terminalId, query);
          const spent = yield* ticketOf(world.brain, world.token);
          const first = yield* handshake(url(`ticket=${spent}`));
          const code = yield* world.brain.server.authGate.issuePairingCode();
          const request = yield* Schema.decodeEffect(PairRequest)({
            code: code.code,
            label: "Peer",
            peer: {
              brainId: PEER_BRAIN,
              name: "Peer",
              baseUrl: "http://127.0.0.1:9",
              secret: PEER_SECRET,
            },
          });

          yield* world.brain.server.authGate.pair(request, Option.none());

          const sent = ThreadId.make("t-terminal-sent-by-peer");
          const sentOrigin = yield* world.brain.access.run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              yield* threads
                .send(
                  new RequestLaunch({
                    threadId: sent,
                    projectId: ProjectId.make("p-terminal-main"),
                    lineage: Option.some({
                      parentThreadId: world.threadId,
                      rootThreadId: world.threadId,
                      relation: "subagent",
                    }),
                    launch: {
                      title: Option.none(),
                      model: Option.none(),
                      workspace: projectCheckout,
                      modeCeiling: "full-access",
                      permissions: { mode: "full-access", allow: [] },
                      budget: NO_LIMIT_BUDGET,
                    },
                    initialPrompt: Option.none(),
                    doneWhen: Option.none(),
                  })
                )
                .pipe(
                  Effect.provideService(CurrentActor, {
                    _tag: "PeerBrain",
                    brainId: BrainId.make(PEER_BRAIN),
                  })
                );

              const state = yield* threads.get(sent);

              return state._tag === "Thread" ? state.origin : Option.none();
            })
          );
          const peerTicket = yield* ticketOf(
            world.brain,
            peerToken(PEER_BRAIN, PEER_SECRET)
          );
          const peerOwnTicket = yield* ticketOf(
            world.brain,
            peerToken(PEER_BRAIN, PEER_SECRET)
          );
          const fresh = yield* ticketOf(world.brain, world.token);

          expect({
            first,
            none: yield* handshake(url("")),
            forged: yield* handshake(url("ticket=forged")),
            spent: yield* handshake(url(`ticket=${spent}`)),
            peer: yield* handshake(url(`ticket=${peerTicket}`)),
            sentOrigin,
            peerOwnThread: yield* handshake(
              terminalPath(world.brain, sent, 1, `ticket=${peerOwnTicket}`)
            ),
            outOfRange: yield* handshake(url(`ticket=${fresh}`, 9)),
            events: eventsIn(world.logs),
          }).toStrictEqual({
            first: 101,
            none: 401,
            forged: 401,
            spent: 401,
            peer: 403,
            sentOrigin: Option.some(PEER_BRAIN),
            peerOwnThread: 403,
            outOfRange: 404,
            events: ["terminal_opened"],
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "reports the shell's exit and writes lifecycle lines without the terminal's text",
    () =>
      withWorld("cairn-terminal-exit-", (world) =>
        Effect.gen(function* () {
          const socket = yield* terminalAs(world, world.threadId, 1);

          yield* socket.type("printf 'sec%s\\n' ret-ink\r");
          yield* printed(socket, "the secret printed", "secret-ink");
          yield* socket.resize(90, 20);
          yield* socket.type("exit 3\r");

          const frames = yield* framesUntil(socket, "the exit", (seen) =>
            seen.some((frame) => frame._tag === "Exited")
          );
          const closed = yield* Deferred.await(socket.closed);
          const logged = world.logs.join("\n");

          expect({
            last: frames.at(-1),
            closed,
            events: eventsIn(world.logs),
            typed: logged.includes("sec%s"),
            printed: logged.includes("secret-ink"),
          }).toStrictEqual({
            last: { _tag: "Exited", exitCode: 3, signal: Option.none() },
            closed: { code: 1000, reason: "exited" },
            events: ["terminal_opened", "terminal_resized", "terminal_exited"],
            typed: false,
            printed: false,
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "ends a terminal that no socket has held for the idle timeout",
    () =>
      withWorld(
        "cairn-terminal-idle-",
        (world) =>
          Effect.gen(function* () {
            const first = yield* terminalAs(world, world.threadId, 1);

            yield* first.type("printf 'mark%s\\n' er\r");
            yield* printed(first, "the marker printed", "marker");
            yield* first.close;
            yield* Deferred.await(first.closed);

            const events = yield* eventually(
              "the idle terminal to close",
              Effect.sync(() => eventsIn(world.logs)),
              (seen) => seen.includes("terminal_closed"),
              QUICK_ANSWER
            );
            const again = yield* terminalAs(world, world.threadId, 1);
            const replayed = yield* awaitAttached(again);

            expect({
              events,
              idle: world.logs.some(
                (line) =>
                  line.includes('"event":"terminal_closed"') &&
                  line.includes('"reason":"idle"')
              ),
              replayed: textOf(replayed).includes("marker"),
              opened: eventsIn(world.logs),
            }).toStrictEqual({
              events: ["terminal_opened", "terminal_closed"],
              idle: true,
              replayed: false,
              opened: ["terminal_opened", "terminal_closed", "terminal_opened"],
            });
          }),
        { ...SETTINGS, idleTimeout: Duration.millis(300) }
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "closes a socket that stops acknowledging output and keeps the one that acknowledges it",
    () =>
      withWorld(
        "cairn-terminal-backlog-",
        (world) =>
          Effect.gen(function* () {
            const reader = yield* terminalAs(world, world.threadId, 1);

            yield* awaitAttached(reader);

            const stalled = yield* terminalAs(
              world,
              world.threadId,
              1,
              "",
              "never acknowledges"
            );

            yield* awaitAttached(stalled);
            yield* reader.type(
              "for i in 1 2 3 4 5; do head -c 40000 /dev/zero | tr '\\0' a; printf '\\n'; sleep 1; done; printf 'fin%s\\n' ished\r"
            );

            const stalledClosed = yield* Deferred.await(stalled.closed);

            yield* printed(reader, "the last burst", "finished");

            expect({
              stalledClosed,
              readerOpen: yield* Deferred.isDone(reader.closed),
            }).toStrictEqual({
              stalledClosed: { code: 4408, reason: "lagging" },
              readerOpen: false,
            });
          }),
        { ...SETTINGS, backlog: 96 * 1024 }
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "answers a ping with a heartbeat",
    () =>
      withWorld("cairn-terminal-ping-", (world) =>
        Effect.gen(function* () {
          const socket = yield* terminalAs(world, world.threadId, 1);

          yield* awaitAttached(socket);
          yield* socket.ping;

          const frames = yield* framesUntil(socket, "the heartbeat", (seen) =>
            seen.some((frame) => frame._tag === "Heartbeat")
          );

          expect(
            frames.filter((frame) => frame._tag === "Heartbeat")
          ).toStrictEqual([{ _tag: "Heartbeat" }]);
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "sends a heartbeat while the shell is quiet",
    () =>
      withWorld(
        "cairn-terminal-heartbeat-",
        (world) =>
          Effect.gen(function* () {
            const socket = yield* terminalAs(world, world.threadId, 1);
            const frames = yield* framesUntil(
              socket,
              "two heartbeats",
              (seen) =>
                seen.filter((frame) => frame._tag === "Heartbeat").length >= 2
            );

            expect(frames[0]?._tag).toBe("Attached");
          }),
        { ...SETTINGS, heartbeat: Duration.millis(200) }
      ),
    TERMINAL_LIMIT
  );
});

describe("terminal shell and scrollback", () => {
  it("starts the login shell from SHELL, then the account's shell, then /bin/sh", () => {
    expect({
      fromEnv: loginShellOf(
        { SHELL: "/usr/bin/zsh" },
        Option.some("/bin/bash")
      ),
      relative: loginShellOf({ SHELL: "zsh" }, Option.some("/bin/bash")),
      neither: loginShellOf({}, Option.none()),
    }).toStrictEqual({
      fromEnv: { file: "/usr/bin/zsh", args: ["-l"] },
      relative: { file: "/bin/bash", args: ["-l"] },
      neither: { file: "/bin/sh", args: ["-l"] },
    });
  });

  it("keeps the newest output within the limit and starts a cut chunk on a new line", () => {
    const chunks = ["old line\n", "middle\n", "half a line\nnewest\n"];
    const kept = trimScrollback(chunks, 35, 15);

    expect({ chunks, kept }).toStrictEqual({ chunks: ["newest\n"], kept: 7 });
  });
});
