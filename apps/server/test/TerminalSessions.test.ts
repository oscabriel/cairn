import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  ArchiveThread,
  DeleteChildThread,
  RequestLaunch,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import { CurrentActor } from "@cairn/domain/Auth";
import { BrainId, DeviceId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { PairRequest } from "@cairn/domain/wire/Access";
import {
  TERMINAL_SNAPSHOT_FORMAT,
  TerminalServerFrame,
} from "@cairn/terminal/TerminalFrames";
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

import { peerToken } from "../src/auth/Tokens.ts";
import { HeartbeatInterval } from "../src/routes/TranscriptRoutes.ts";
import {
  GHOSTTY_WASM,
  TerminalScreenWasm,
} from "../src/terminal/TerminalScreens.ts";
import {
  ATTACHMENT_BACKLOG_CHARS,
  loginShellOf,
  sharedGridOf,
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
  send,
  handshake,
  pairDevice,
  postJson,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { decodeSnapshot } from "./GhosttyProbe.ts";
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
  readonly reply: (data: string) => Effect.Effect<void>;
  readonly run: (data: string) => Effect.Effect<void>;
  readonly resize: (cols: number, rows: number) => Effect.Effect<void>;
  readonly hide: Effect.Effect<void>;
  readonly ping: Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

type Acknowledging = "acknowledges" | "never acknowledges";

interface Settings {
  readonly idleTimeout: Duration.Duration;
  readonly heartbeat: Duration.Duration;
  readonly backlog: number;
  readonly wasm?: string;
}

const SETTINGS: Settings = {
  idleTimeout: TERMINAL_IDLE_TIMEOUT,
  heartbeat: Duration.hours(1),
  backlog: ATTACHMENT_BACKLOG_CHARS,
};

interface World {
  readonly brain: Brain;
  readonly token: string;
  readonly deviceId: DeviceId;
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
      reply: (data: string) => sendFrame({ _tag: "Reply", data }),
      run: (data: string) => sendFrame({ _tag: "Run", data }),
      resize: (cols: number, rows: number) =>
        sendFrame({ _tag: "Resize", cols, rows }),
      hide: sendFrame({ _tag: "Hidden" }),
      ping: sendFrame({ _tag: "Ping" }),
      close: Effect.sync(() => {
        socket.close();
      }),
    };
  });

const decodedTexts = new Map<string, string>();

const snapshotText = (snapshot: string): string => {
  const known = decodedTexts.get(snapshot);

  if (known !== undefined) {
    return known;
  }

  const decoded = decodeSnapshot(snapshot);
  const text = decoded.text();

  decodedTexts.set(snapshot, text);

  return text;
};

const textOf = (frames: ReadonlyArray<TerminalServerFrame>): string =>
  frames
    .map((frame) => {
      if (frame._tag === "Attached") {
        return frame.snapshot === undefined
          ? frame.scrollback
          : snapshotText(frame.snapshot);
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

const endTerminal = (
  world: World,
  threadId: ThreadId,
  terminalId: number,
  headers: Record<string, string>,
  sessionId = "gone"
) =>
  Effect.map(
    send(
      `${world.brain.server.baseUrl}/api/threads/${threadId}/terminals/${String(terminalId)}?session=${sessionId}`,
      { method: "DELETE", headers }
    ),
    (reply) => reply.status
  );

const closedWith = (logs: ReadonlyArray<string>, reason: string) =>
  logs.filter(
    (line) =>
      line.includes('"event":"terminal_closed"') &&
      line.includes(`"reason":"${reason}"`)
  );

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
      Effect.provideService(TerminalScreenWasm, settings.wasm ?? GHOSTTY_WASM),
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

    return yield* use({
      brain,
      token: device.token,
      deviceId: DeviceId.make(device.deviceId),
      logs,
      root,
      threadId,
    });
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

          yield* socket.type(`printf 'in:%s:%s:\\n' "$PWD" "$TERM_PROGRAM"\r`);
          yield* printed(
            socket,
            "the folder printed",
            `in:${world.root}:Cairn:`
          );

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
            events: [
              "terminal_opened",
              "terminal_attached",
              "terminal_closed",
              "terminal_refused",
            ],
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
            events: eventsIn(world.logs).filter(
              (event) => event !== "terminal_detached"
            ),
          }).toStrictEqual({
            first: 101,
            none: 401,
            forged: 401,
            spent: 401,
            peer: 403,
            sentOrigin: Option.some(PEER_BRAIN),
            peerOwnThread: 403,
            outOfRange: 404,
            events: ["terminal_opened", "terminal_attached"],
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
            deviceNamed: world.logs
              .filter((line) =>
                /"event":"terminal_(?:opened|attached)"/u.test(line)
              )
              .map((line) => line.includes(`"deviceId":"${world.deviceId}"`)),
            printed: logged.includes("secret-ink"),
          }).toStrictEqual({
            last: { _tag: "Exited", exitCode: 3, signal: Option.none() },
            closed: { code: 1000, reason: "exited" },
            events: [
              "terminal_opened",
              "terminal_attached",
              "terminal_resized",
              "terminal_exited",
            ],
            typed: false,
            printed: false,
            deviceNamed: [true, true],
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
              events: [
                "terminal_opened",
                "terminal_attached",
                "terminal_detached",
                "terminal_closed",
              ],
              idle: true,
              replayed: false,
              opened: [
                "terminal_opened",
                "terminal_attached",
                "terminal_detached",
                "terminal_closed",
                "terminal_opened",
                "terminal_attached",
              ],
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

describe("shared, fresh and ended terminals", () => {
  it.live(
    "replays a snapshot with the alternate screen to a socket that comes back",
    () =>
      withWorld("cairn-terminal-snapshot-", (world) =>
        Effect.gen(function* () {
          const first = yield* terminalAs(world, world.threadId, 1);

          yield* first.type("printf 'mark%s\\n' er\r");
          yield* printed(first, "the marker printed", "marker");
          yield* first.type(
            "printf '\\033[?1049h\\033[2J\\033[Halt%s' view; sleep 30\r"
          );
          yield* printed(first, "the alternate screen drawn", "altview");
          yield* first.close;
          yield* Deferred.await(first.closed);

          const again = yield* terminalAs(
            world,
            world.threadId,
            1,
            `&snapshot=${TERMINAL_SNAPSHOT_FORMAT}`
          );
          const [attached] = yield* awaitAttached(again);

          const snapshot =
            attached?._tag === "Attached" ? attached.snapshot : undefined;
          const scrollback =
            attached?._tag === "Attached" ? attached.scrollback : undefined;

          expect(snapshot).toBeDefined();

          const older = yield* terminalAs(
            world,
            world.threadId,
            1,
            "&snapshot=older"
          );
          const [fallback] = yield* awaitAttached(older);

          expect(
            fallback?._tag === "Attached" &&
              fallback.scrollback.includes("altview")
          ).toBeTruthy();
          expect(fallback).not.toHaveProperty("snapshot");

          const screen = decodeSnapshot(snapshot ?? "");
          const onAlternate = screen.text();

          screen.write("\u001B[?1049l");

          expect({
            scrollback,
            alternate: screen.alternate,
            onAlternate: onAlternate.includes("altview"),
            primary: screen.text().includes("marker"),
            size: [screen.cols, screen.rows],
          }).toStrictEqual({
            scrollback: "",
            alternate: true,
            onAlternate: true,
            primary: true,
            size: [120, 30],
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "keeps raw scrollback when the screen's WebAssembly cannot load",
    () =>
      withWorld(
        "cairn-terminal-raw-",
        (world) =>
          Effect.gen(function* () {
            const first = yield* terminalAs(world, world.threadId, 1);

            yield* first.type("printf 'mark%s\\n' er\r");
            yield* printed(first, "the marker printed", "marker");
            yield* first.close;
            yield* Deferred.await(first.closed);

            const again = yield* terminalAs(
              world,
              world.threadId,
              1,
              `&snapshot=${TERMINAL_SNAPSHOT_FORMAT}`
            );
            const [attached] = yield* awaitAttached(again);

            expect({
              snapshot: attached?._tag === "Attached" && "snapshot" in attached,
              scrollback:
                attached?._tag === "Attached" &&
                attached.scrollback.includes("marker"),
              degraded: eventsIn(world.logs).includes("terminal_degraded"),
            }).toStrictEqual({
              snapshot: false,
              scrollback: true,
              degraded: true,
            });
          }),
        { ...SETTINGS, wasm: "/nonexistent/ghostty-vt.wasm" }
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "sizes a shared terminal to its smallest viewer and grows back when it leaves",
    () =>
      withWorld("cairn-terminal-grid-", (world) =>
        Effect.gen(function* () {
          const wide = yield* terminalAs(
            world,
            world.threadId,
            1,
            "&cols=100&rows=40"
          );

          yield* awaitAttached(wide);

          const narrow = yield* terminalAs(
            world,
            world.threadId,
            1,
            "&cols=80&rows=24"
          );
          const [narrowAttached] = yield* awaitAttached(narrow);

          yield* framesUntil(wide, "the shrunk grid", (frames) =>
            frames.some((frame) => frame._tag === "Grid")
          );
          yield* wide.type("stty size\r");
          yield* printed(wide, "the shared size", "24 80");
          yield* narrow.hide;
          yield* framesUntil(
            wide,
            "the hidden viewer to release the grid",
            (frames) =>
              frames.filter((frame) => frame._tag === "Grid").length >= 2
          );
          yield* narrow.resize(80, 24);
          yield* framesUntil(
            wide,
            "the visible viewer to share the grid",
            (frames) =>
              frames.filter((frame) => frame._tag === "Grid").length >= 3
          );
          yield* narrow.close;

          const grown = yield* framesUntil(
            wide,
            "the grown grid",
            (frames) =>
              frames.filter((frame) => frame._tag === "Grid").length >= 4
          );

          yield* wide.type("stty size\r");
          yield* printed(wide, "the wide size again", "40 100");

          expect({
            narrowAttached: narrowAttached?._tag === "Attached" && [
              narrowAttached.cols,
              narrowAttached.rows,
            ],
            grids: grown.filter((frame) => frame._tag === "Grid"),
          }).toStrictEqual({
            narrowAttached: [80, 24],
            grids: [
              { _tag: "Grid", cols: 80, rows: 24 },
              { _tag: "Grid", cols: 100, rows: 40 },
              { _tag: "Grid", cols: 80, rows: 24 },
              { _tag: "Grid", cols: 100, rows: 40 },
            ],
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "passes replies from one viewer only, until it leaves",
    () =>
      withWorld("cairn-terminal-reply-", (world) =>
        Effect.gen(function* () {
          const owner = yield* terminalAs(world, world.threadId, 1);

          yield* awaitAttached(owner);

          const other = yield* terminalAs(world, world.threadId, 1);

          yield* awaitAttached(other);
          yield* owner.type(
            "printf 'rea%s\\n' dy; read a; read b; printf 'go%s:%s:%s\\n' t \"$a\" \"$b\"\r"
          );
          yield* printed(owner, "the shell reading", "ready");
          yield* owner.reply("ay");
          yield* printed(owner, "the owner's reply echoed", "ay");
          yield* other.reply("bee");
          yield* owner.type("\r");
          yield* owner.close;
          yield* Deferred.await(owner.closed);
          yield* eventually(
            "the owner to detach",
            Effect.sync(() => eventsIn(world.logs)),
            (events) => events.includes("terminal_detached"),
            QUICK_ANSWER
          );
          yield* other.reply("cee\r");

          yield* printed(other, "both reads", "got:");

          const answered = /got:[^\r\n]*/u.exec(textOf(other.seen))?.[0];

          expect(answered).toBe("got:ay:cee");
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "only one simultaneous fresh attach can start a shell in a terminal slot",
    () =>
      withWorld("cairn-terminal-concurrent-", (world) =>
        Effect.gen(function* () {
          const tickets = yield* Effect.forEach([1, 2, 3, 4], () =>
            ticketOf(world.brain, world.token)
          );
          const statuses = yield* Effect.forEach(
            tickets,
            (ticket) =>
              handshake(
                terminalPath(
                  world.brain,
                  world.threadId,
                  1,
                  `ticket=${ticket}&fresh=1`
                )
              ),
            { concurrency: "unbounded" }
          );

          expect(statuses.toSorted((a, b) => a - b)).toStrictEqual([
            101, 409, 409, 409,
          ]);
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "runs a command once, only in a terminal its socket opened fresh",
    () =>
      withWorld("cairn-terminal-run-", (world) =>
        Effect.gen(function* () {
          const occupied = yield* terminalAs(world, world.threadId, 1);

          yield* awaitAttached(occupied);

          const ticket = yield* ticketOf(world.brain, world.token);
          const refusedFresh = yield* handshake(
            terminalPath(
              world.brain,
              world.threadId,
              1,
              `ticket=${ticket}&fresh=1`
            )
          );
          const fresh = yield* terminalAs(world, world.threadId, 2, "&fresh=1");

          yield* awaitAttached(fresh);
          yield* fresh.run("printf 'r%s\\n' an\r");
          yield* printed(fresh, "the run", "ran");
          yield* fresh.run("printf 'tw%s\\n' ice\r");
          yield* fresh.type("printf 'do%s\\n' ne\r");
          yield* printed(fresh, "the input after the run", "done");

          yield* occupied.run("printf 'nev%s\\n' er\r");
          yield* occupied.type("printf 'fin%s\\n' al\r");
          yield* printed(occupied, "the input after a refused run", "final");

          const typedFirst = yield* terminalAs(
            world,
            world.threadId,
            3,
            "&fresh=1"
          );

          yield* awaitAttached(typedFirst);
          yield* typedFirst.type("printf 'fir%s\\n' st\r");
          yield* typedFirst.run("printf 'la%s\\n' te\r");
          yield* typedFirst.type("printf 'en%s\\n' d\r");
          yield* printed(typedFirst, "the input after a late run", "end");

          const replayed = yield* terminalAs(world, world.threadId, 2);

          yield* awaitAttached(replayed);
          yield* replayed.run("printf 'rep%s\\n' layed\r");
          yield* replayed.type("printf 'ov%s\\n' er\r");
          yield* printed(replayed, "the input after a replayed run", "over");

          expect({
            refusedFresh,
            twice: textOf(fresh.seen).includes("twice"),
            never: textOf(occupied.seen).includes("never"),
            late: textOf(typedFirst.seen).includes("late"),
            replayed: textOf(replayed.seen).includes("replayed"),
            ran: eventsIn(world.logs).filter(
              (event) => event === "terminal_ran"
            ).length,
          }).toStrictEqual({
            refusedFresh: 409,
            twice: false,
            never: false,
            late: false,
            replayed: false,
            ran: 1,
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "ends a terminal on an explicit close and refuses one from a peer or a stranger",
    () =>
      withWorld("cairn-terminal-close-", (world) =>
        Effect.gen(function* () {
          const socket = yield* terminalAs(world, world.threadId, 1);

          yield* socket.type("printf 'mark%s\\n' er\r");
          yield* printed(socket, "the marker printed", "marker");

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

          const peer = yield* endTerminal(
            world,
            world.threadId,
            1,
            bearer(peerToken(PEER_BRAIN, PEER_SECRET))
          );
          const stranger = yield* endTerminal(world, world.threadId, 1, {});
          const attached = socket.seen.find(
            (frame) => frame._tag === "Attached"
          );
          const sessionId = attached?.sessionId;
          expect(sessionId).toBeDefined();
          const ended = yield* endTerminal(
            world,
            world.threadId,
            1,
            bearer(world.token),
            sessionId
          );
          const frames = yield* framesUntil(
            socket,
            "the closed frame",
            (seen) => seen.some((frame) => frame._tag === "Closed")
          );
          const closed = yield* Deferred.await(socket.closed);
          const again = yield* terminalAs(world, world.threadId, 1);
          const replayed = yield* awaitAttached(again);

          yield* endTerminal(
            world,
            world.threadId,
            1,
            bearer(world.token),
            sessionId
          );
          yield* again.type("printf 'still%s\\n' here\r");
          yield* printed(
            again,
            "the replacement shell is still alive",
            "stillhere"
          );

          expect({
            peer,
            stranger,
            ended,
            idle: yield* endTerminal(
              world,
              world.threadId,
              5,
              bearer(world.token)
            ),
            outOfRange: yield* endTerminal(
              world,
              world.threadId,
              9,
              bearer(world.token)
            ),
            last: frames.at(-1),
            closed,
            replayed: textOf(replayed).includes("marker"),
            byDevice: closedWith(world.logs, "closed").map((line) =>
              line.includes(`"deviceId":"${world.deviceId}"`)
            ),
          }).toStrictEqual({
            peer: 403,
            stranger: 401,
            ended: 204,
            idle: 204,
            outOfRange: 404,
            last: { _tag: "Closed", reason: "closed" },
            closed: { code: 1000, reason: "closed" },
            replayed: false,
            byDevice: [true],
          });
        })
      ),
    TERMINAL_LIMIT
  );

  it.live(
    "ends a revoked device's own terminals, attached or not, and keeps a terminal another device shares",
    () =>
      withWorld("cairn-terminal-revoke-", (world) =>
        Effect.gen(function* () {
          const other = yield* pairDevice(world.brain, "Terminal phone");
          const otherWorld = { ...world, token: other.token };
          const detached = yield* terminalAs(world, world.threadId, 1);

          yield* detached.type("printf 'mark%s\\n' er\r");
          yield* printed(detached, "the marker printed", "marker");
          yield* detached.close;
          yield* Deferred.await(detached.closed);

          const attached = yield* terminalAs(world, world.threadId, 2);

          yield* awaitAttached(attached);

          const sharedByOther = yield* terminalAs(
            otherWorld,
            world.threadId,
            3
          );

          yield* awaitAttached(sharedByOther);

          const sharedByRevoked = yield* terminalAs(world, world.threadId, 3);

          yield* awaitAttached(sharedByRevoked);
          yield* world.brain.server.authGate.notifyRevoked(world.deviceId);

          const attachedClosed = yield* Deferred.await(attached.closed);
          const sharedClosed = yield* Deferred.await(sharedByRevoked.closed);

          yield* eventually(
            "both of the revoked device's terminals to close",
            Effect.sync(() => closedWith(world.logs, "revoked")),
            (lines) => lines.length >= 2,
            QUICK_ANSWER
          );
          yield* sharedByOther.type("printf 'sti%s\\n' ll\r");
          yield* printed(sharedByOther, "the shared terminal", "still");

          const reopened = yield* terminalAs(otherWorld, world.threadId, 1);
          const replayed = yield* awaitAttached(reopened);

          expect({
            attachedClosed,
            sharedClosed,
            revoked: closedWith(world.logs, "revoked")
              .map(
                (line) =>
                  `${/"terminalId":(?<id>\d)/u.exec(line)?.groups?.id ?? "?"}:${String(line.includes(`"deviceId":"${world.deviceId}"`))}`
              )
              .toSorted(),
            kept: eventsIn(world.logs).includes("terminal_kept"),
            sharedOpen: yield* Deferred.isDone(sharedByOther.closed),
            replayed: textOf(replayed).includes("marker"),
          }).toStrictEqual({
            attachedClosed: { code: 4401, reason: "revoked" },
            sharedClosed: { code: 4401, reason: "revoked" },
            revoked: ["1:true", "2:true"],
            kept: true,
            sharedOpen: false,
            replayed: false,
          });
        })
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

  it("sizes a shared grid to the narrowest and shortest viewer that reported a size", () => {
    expect({
      none: sharedGridOf([Option.none(), Option.none()]),
      mixed: sharedGridOf([
        Option.some({ cols: 100, rows: 24 }),
        Option.none(),
        Option.some({ cols: 80, rows: 40 }),
      ]),
    }).toStrictEqual({
      none: Option.none(),
      mixed: Option.some({ cols: 80, rows: 24 }),
    });
  });

  it("keeps the newest output within the limit and starts a cut chunk on a new line", () => {
    const chunks = ["old line\n", "middle\n", "half a line\nnewest\n"];
    const kept = trimScrollback(chunks, 35, 15);

    expect({ chunks, kept }).toStrictEqual({ chunks: ["newest\n"], kept: 7 });
  });
});
