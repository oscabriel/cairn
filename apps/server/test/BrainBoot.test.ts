import { mkdirSync } from "node:fs";
import path from "node:path";

import { BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import { SCRATCH_PROJECT_ID } from "../src/model/BootSeed.ts";
import {
  BRAIN_CONNECT_SOURCES,
  CONTENT_SECURITY_POLICY,
} from "../src/routes/StaticRoutes.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  respond,
  send,
  textTurn,
  withApi,
} from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const BOOT_LIMIT = testLimit(120_000);

const PROBING_ORIGIN = "https://pwa.example.test";

const History = Schema.Struct({ items: Schema.Array(Schema.Unknown) });

const directivesOf = (policy: string): ReadonlyArray<string> =>
  policy.split(";").map((directive) => directive.trim());

const launchedThread = (detail: ThreadDetail | null) =>
  detail !== null && detail.thread._tag === "Thread" && detail.thread.launched;

describe("a freshly booted brain", () => {
  it("lets a brain-served page connect to other paired brains", () => {
    const directives = directivesOf(CONTENT_SECURITY_POLICY);

    expect({
      sources: BRAIN_CONNECT_SOURCES,
      kept: [
        "connect-src 'self' http: https: ws: wss:",
        "script-src 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "default-src 'self'",
      ].filter((directive) => directives.includes(directive)).length,
    }).toStrictEqual({
      sources: ["'self'", "http:", "https:", "ws:", "wss:"],
      kept: 5,
    });
  });

  it.live(
    "answers discovery from any origin, holds its scratch project and seeds its settings",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-boot-seed-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const probe = (route: string) =>
          Effect.promise(async () => {
            const response = await fetch(`${brain.server.baseUrl}${route}`, {
              headers: { origin: PROBING_ORIGIN },
            });

            await response.body?.cancel();

            return {
              status: response.status,
              allowOrigin: response.headers.get("access-control-allow-origin"),
            };
          });
        const descriptor = yield* probe("/api/auth/descriptor");
        const health = yield* probe("/health");
        const whoami = yield* probe("/api/auth/whoami");
        const device = yield* pairDevice(brain, "Boot laptop");
        const scratchThread = ThreadId.make("t-boot-scratch");

        const seeded = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            const sidebar = yield* eventually(
              "the scratch project to reach the sidebar",
              api.ShellSidebarView.get(BRAIN_KEY),
              (shown) =>
                shown !== null &&
                shown.rows.some(
                  (row) => row.isScratch && row.projectId === SCRATCH_PROJECT_ID
                )
            );
            const settings = yield* eventually(
              "the seeded settings to reach the view",
              api.SettingsView.get(BRAIN_KEY),
              (shown) => shown !== null && Option.isSome(shown.settings.brainId)
            );

            yield* api.LaunchScratchThread({
              threadId: scratchThread,
              projectId: SCRATCH_PROJECT_ID,
              launch: {
                title: Option.some(Title.make("Scratch")),
                model: Option.some(FAUX_MODEL),
                workspace: { _tag: "ScratchDir", path: Option.none() },
                modeCeiling: "full-access",
                permissions: { mode: "full-access", allow: [] },
                budget: NO_LIMIT_BUDGET,
              },
            });

            const scratch = yield* eventually(
              "the scratch thread to launch",
              api.ThreadDetailView.get(scratchThread),
              launchedThread
            );

            return {
              scratchRows:
                sidebar?.rows.filter((row) => row.isScratch).length ?? 0,
              brainId: Option.getOrNull(
                settings?.settings.brainId ?? Option.none()
              ),
              name: Option.getOrNull(settings?.settings.name ?? Option.none()),
              scratchLaunched: launchedThread(scratch),
            };
          })
        );

        yield* brain.stop;

        expect({
          descriptor,
          health,
          whoami,
          seeded,
        }).toStrictEqual({
          descriptor: { status: 200, allowOrigin: "*" },
          health: { status: 200, allowOrigin: "*" },
          whoami: { status: 403, allowOrigin: "*" },
          seeded: {
            scratchRows: 1,
            brainId: brain.server.brainId,
            name: brain.server.config.name,
            scratchLaunched: true,
          },
        });
      }).pipe(Effect.scoped),
    BOOT_LIMIT
  );

  it.live(
    "takes the first message right after a hero launch without losing it",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-boot-hero-");
        const root = path.join(dir, "project");
        const projectId = ProjectId.make("p-boot-hero");
        const threadId = ThreadId.make("t-boot-hero");
        const firstMessage = "Plan the raised beds.";

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Hero laptop");

        yield* respond(brain, [textTurn("Three beds along the south fence.")]);

        const asked = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId,
              title: Title.make("Garden"),
              root,
              isScratch: false,
            });
            yield* api.LaunchProjectThread({
              threadId,
              projectId,
              launch: {
                title: Option.none(),
                model: Option.some(FAUX_MODEL),
                workspace: { _tag: "ProjectCheckout", branch: Option.none() },
                modeCeiling: "full-access",
                permissions: { mode: "full-access", allow: [] },
                budget: NO_LIMIT_BUDGET,
              },
            });

            return yield* postJson(
              `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
              { text: firstMessage, requestId: "hero-first-turn" },
              bearer(device.token)
            );
          })
        );
        const again = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
          { text: firstMessage, requestId: "hero-first-turn" },
          bearer(device.token)
        );
        const history = yield* eventually(
          "the first turn to reach the transcript",
          send(`${brain.server.baseUrl}/api/threads/${threadId}/history`, {
            headers: bearer(device.token),
          }).pipe(
            Effect.flatMap((reply) =>
              Schema.decodeUnknownEffect(History)(reply.body)
            ),
            Effect.map((window) => JSON.stringify(window.items)),
            Effect.orElseSucceed(() => "")
          ),
          (text) =>
            text.includes(firstMessage) &&
            text.includes("Three beds along the south fence.")
        );

        yield* brain.stop;

        expect({
          asked: asked.status,
          again: again.status,
          asked_once: history.split(firstMessage).length - 1,
        }).toStrictEqual({ asked: 202, again: 202, asked_once: 1 });
      }).pipe(Effect.scoped),
    BOOT_LIMIT
  );
});
