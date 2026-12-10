import { mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Option, Queue, Schema } from "effect";
import type { Scope } from "effect";

import { TranscriptHeartbeat } from "../src/routes/TranscriptRoutes.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const HEARTBEAT_LIMIT = testLimit(120_000);

const QUICK_ANSWER = testLimit(5000);

const Ticket = Schema.Struct({ ticket: Schema.String });

const Tagged = Schema.fromJsonString(Schema.Struct({ _tag: Schema.String }));

const tagOf = Schema.decodeUnknownOption(Tagged);

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

interface DeviceSocket {
  readonly messages: Queue.Queue<string>;
  readonly send: (text: string) => Effect.Effect<void>;
}

const openDeviceSocket = (
  url: string
): Effect.Effect<Option.Option<DeviceSocket>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const messages = yield* Queue.unbounded<string>();
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => new WebSocket(url)),
      (opened) =>
        Effect.sync(() => {
          opened.close();
        })
    );
    const opened = yield* Effect.callback<boolean>((resume) => {
      socket.addEventListener("message", (event) => {
        Queue.offerUnsafe(messages, String(event.data));
      });
      socket.addEventListener("open", () => {
        resume(Effect.succeed(true));
      });
      socket.addEventListener("error", () => {
        resume(Effect.succeed(false));
      });
    });

    return opened
      ? Option.some({
          messages,
          send: (text: string) =>
            Effect.sync(() => {
              socket.send(text);
            }),
        })
      : Option.none();
  });

const threadOf = (detail: ThreadDetail | null) =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const launchedThread = Effect.fnUntraced(function* (
  brain: Brain,
  token: string,
  root: string
) {
  const ids = {
    projectId: ProjectId.make("p-heartbeat"),
    threadId: ThreadId.make("t-heartbeat"),
  };

  mkdirSync(root);

  yield* withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: ids.projectId,
        title: Title.make("Heartbeat"),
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

const transcriptSocket = Effect.fnUntraced(function* (
  brain: Brain,
  token: string,
  threadId: ThreadId
) {
  const reply = yield* postJson(
    `${brain.server.baseUrl}/api/auth/ws-ticket`,
    {},
    bearer(token)
  );
  const { ticket } = yield* Schema.decodeUnknownEffect(Ticket)(reply.body);
  return yield* openDeviceSocket(
    `${brain.server.wsUrl}/api/threads/${threadId}/transcript?ticket=${ticket}`
  );
});

const tagsUntil = (
  socket: DeviceSocket,
  what: string,
  done: (tags: ReadonlyArray<string>) => boolean,
  limit: number
) => {
  const seen: Array<string> = [];

  return eventually(
    what,
    Effect.map(Queue.takeAll(socket.messages), (batch) => {
      for (const text of batch) {
        seen.push(
          Option.match(tagOf(text), {
            onNone: () => "unreadable",
            onSome: (event) => event._tag,
          })
        );
      }

      return [...seen];
    }),
    done,
    limit
  );
};

const withBrain = <A, E>(
  heartbeatEvery: Duration.Duration,
  prefix: string,
  use: (socket: DeviceSocket) => Effect.Effect<A, E>
) =>
  Effect.gen(function* () {
    const dir = yield* tempDir(prefix);
    const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") }).pipe(
      Effect.provideService(TranscriptHeartbeat, heartbeatEvery)
    );

    yield* Effect.addFinalizer(() => brain.stop);

    const device = yield* pairDevice(brain, "Heartbeat laptop");
    const threadId = yield* launchedThread(
      brain,
      device.token,
      path.join(dir, "project")
    );
    const socket = Option.getOrThrow(
      yield* transcriptSocket(brain, device.token, threadId)
    );

    return yield* use(socket);
  }).pipe(Effect.scoped);

describe("transcript socket heartbeat", () => {
  it.live(
    "sends a quiet transcript socket a heartbeat every interval",
    () =>
      withBrain(Duration.millis(300), "cairn-heartbeat-tick-", (socket) =>
        Effect.gen(function* () {
          const tags = yield* tagsUntil(
            socket,
            "two heartbeats on a quiet socket",
            (seen) => seen.filter((tag) => tag === "Heartbeat").length >= 2,
            QUICK_ANSWER
          );

          expect(tags[0]).toBe("Snapshot");
          expect(tags.filter((tag) => tag === "Heartbeat")).toHaveLength(
            tags.length - 1
          );
        })
      ),
    HEARTBEAT_LIMIT
  );

  it.live(
    "answers a frame from the device with a heartbeat at once",
    () =>
      withBrain(Duration.hours(1), "cairn-heartbeat-probe-", (socket) =>
        Effect.gen(function* () {
          yield* tagsUntil(
            socket,
            "the snapshot",
            (seen) => seen.includes("Snapshot"),
            QUICK_ANSWER
          );
          yield* socket.send("ping");

          const tags = yield* tagsUntil(
            socket,
            "a heartbeat answering the probe",
            (seen) => seen.includes("Heartbeat"),
            QUICK_ANSWER
          );

          expect(tags).toStrictEqual(["Heartbeat"]);
        })
      ),
    HEARTBEAT_LIMIT
  );
});
