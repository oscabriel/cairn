import { mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { describe, expect, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Logger,
  Option,
  Queue,
  References,
  Schema,
} from "effect";

import { HeartbeatInterval } from "../src/routes/TranscriptRoutes.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  openSocket,
  pairDevice,
  postJson,
  withApi,
} from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const CLOSE_LIMIT = testLimit(120_000);

const Ticket = Schema.Struct({ ticket: Schema.String });

const PROJECT = ProjectId.make("p-socket-close");

const THREAD = ThreadId.make("t-socket-close");

const CLOSED_LINE = "a transcript socket closed";

const launchedOf = (detail: ThreadDetail | null) =>
  detail !== null && detail.thread._tag === "Thread" && detail.thread.launched;

describe("a transcript socket the client closed", () => {
  it.live(
    "is let go by the brain at once, with no heartbeat or revocation to wait for",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-socket-close-");
        const root = path.join(dir, "project");
        const logs: Array<string> = [];
        const brain = yield* bootBrain({
          dataDir: path.join(dir, "brain"),
        }).pipe(
          Effect.provideService(HeartbeatInterval, Duration.hours(1)),
          Effect.provideService(
            Logger.CurrentLoggers,
            new Set([
              Logger.make((options) => {
                logs.push(String(options.message));
              }),
            ])
          ),
          Effect.provideService(References.MinimumLogLevel, "All")
        );

        yield* Effect.addFinalizer(() => brain.stop);

        const device = yield* pairDevice(brain, "Closing laptop");

        mkdirSync(root, { recursive: true });

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId: PROJECT,
              title: Title.make("Socket close"),
              root,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              {
                threadId: THREAD,
                projectId: PROJECT,
                launch: {
                  title: Option.none(),
                  model: Option.some(FAUX_MODEL),
                  workspace: {
                    _tag: "ProjectCheckout",
                    branch: Option.none(),
                    path: Option.none(),
                  },
                  modeCeiling: "full-access",
                  permissions: { mode: "full-access", allow: [] },
                  budget: NO_LIMIT_BUDGET,
                },
              },
              { consistency: "strong" }
            );

            return yield* eventually(
              "the thread to launch",
              api.ThreadDetailView.get(THREAD),
              launchedOf
            );
          })
        );

        const reply = yield* postJson(
          `${brain.server.baseUrl}/api/auth/ws-ticket`,
          {},
          bearer(device.token)
        );
        const { ticket } = yield* Schema.decodeUnknownEffect(Ticket)(
          reply.body
        );
        const opened = yield* openSocket(
          `${brain.server.wsUrl}/api/threads/${THREAD}/transcript?ticket=${ticket}`
        );

        if (opened._tag !== "Open") {
          expect(opened).toStrictEqual({ _tag: "Open" });
          return;
        }

        yield* Queue.take(opened.socket.messages);

        const before = logs.filter((line) => line.includes(CLOSED_LINE));

        yield* opened.socket.close;

        const after = yield* eventually(
          "the brain to let the closed socket go",
          Effect.sync(() => logs.filter((line) => line.includes(CLOSED_LINE))),
          (lines) => lines.length > 0
        );

        expect({ before, after: after.length }).toStrictEqual({
          before: [],
          after: 1,
        });
      }).pipe(Effect.scoped),
    CLOSE_LIMIT
  );
});
