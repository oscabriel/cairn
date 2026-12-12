import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

const withGitEnv = (remotes: string) => {
  const overrides: Readonly<Record<string, string>> = {
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: `url.file://${remotes}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/",
    GIT_CONFIG_KEY_1: `url.file://${remotes}/.insteadOf`,
    GIT_CONFIG_VALUE_1: "git@github.com:",
    GIT_CONFIG_KEY_2: "commit.gpgsign",
    GIT_CONFIG_VALUE_2: "false",
    GIT_AUTHOR_NAME: "Cairn Test",
    GIT_AUTHOR_EMAIL: "test@cairn.invalid",
    GIT_COMMITTER_NAME: "Cairn Test",
    GIT_COMMITTER_EMAIL: "test@cairn.invalid",
  };

  return Effect.acquireRelease(
    Effect.sync(() => {
      const before = Object.fromEntries(
        Object.keys(overrides).map((key) => [key, process.env[key]] as const)
      );

      Object.assign(process.env, overrides);

      return before;
    }),
    (before) =>
      Effect.sync(() => {
        for (const [key, value] of Object.entries(before)) {
          if (value === undefined) {
            Reflect.deleteProperty(process.env, key);
          } else {
            process.env[key] = value;
          }
        }
      })
  );
};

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
        "script-src 'self' 'wasm-unsafe-eval'",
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
                workspace: {
                  _tag: "ProjectCheckout",
                  branch: Option.none(),
                  path: Option.none(),
                },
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

  it.live(
    "lists the folders of the nearest folder that exists, for a paired device only",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-boot-folders-");
        const root = path.join(dir, "code");
        const garden = path.join(root, "garden");
        const vault = path.join(root, "vault");

        mkdirSync(path.join(garden, ".git"), { recursive: true });
        mkdirSync(path.join(root, "attic"));
        mkdirSync(path.join(root, ".cache"));
        mkdirSync(vault, { mode: 0o000 });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            chmodSync(vault, 0o700);
          })
        );
        writeFileSync(path.join(root, "notes.txt"), "");
        symlinkSync(path.join(root, "attic"), path.join(root, "loft"));

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");
        const foldersAt = (folder: string, headers: Record<string, string>) =>
          send(
            `${brain.server.baseUrl}/api/folders?path=${encodeURIComponent(folder)}`,
            { headers }
          );
        const paired = bearer(device.token);
        const unsigned = yield* foldersAt(root, {});
        const listed = yield* foldersAt(root, paired);
        const nearest = yield* foldersAt(
          path.join(garden, "missing", "deeper"),
          paired
        );
        const unreadable = yield* foldersAt(vault, paired);
        const relative = yield* foldersAt("code", paired);
        const home = yield* send(`${brain.server.baseUrl}/api/folders`, {
          headers: paired,
        });

        yield* brain.stop;

        expect({
          unsigned: unsigned.status,
          listed,
          nearest,
          unreadable,
          relative: relative.status,
          home: home.status,
        }).toStrictEqual({
          unsigned: 401,
          listed: {
            status: 200,
            body: {
              path: root,
              parent: dir,
              folders: [
                {
                  name: "attic",
                  path: path.join(root, "attic"),
                  isRepo: false,
                },
                { name: "garden", path: garden, isRepo: true },
                { name: "loft", path: path.join(root, "loft"), isRepo: false },
                { name: "vault", path: vault, isRepo: false },
              ],
            },
          },
          nearest: {
            status: 200,
            body: { path: garden, parent: root, folders: [] },
          },
          unreadable: {
            status: 409,
            body: {
              code: "folder_unreadable",
              message: `The brain cannot read ${vault}.`,
            },
          },
          relative: 400,
          home: 200,
        });
      }).pipe(Effect.scoped),
    BOOT_LIMIT
  );

  it.live(
    "clones a GitHub repo and starts a new repo inside a folder a paired device picks",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-boot-repos-");
        const remotes = path.join(dir, "remotes");
        const code = path.join(dir, "code");
        const cloned = path.join(code, "raised-beds");
        const created = path.join(code, "Herb-spiral");

        mkdirSync(code);
        execFileSync("git", [
          "init",
          "--quiet",
          "--bare",
          path.join(remotes, "garden", "raised-beds.git"),
        ]);
        yield* withGitEnv(remotes);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Repo laptop");
        const paired = bearer(device.token);
        const clone = (body: unknown, headers: Record<string, string>) =>
          postJson(`${brain.server.baseUrl}/api/folders/clone`, body, headers);
        const create = (body: unknown, headers: Record<string, string>) =>
          postJson(`${brain.server.baseUrl}/api/folders/create`, body, headers);
        const beds = {
          address: "https://github.com/garden/raised-beds",
          parent: code,
        };
        const spiral = { title: "Herb spiral", parent: code };

        const unsignedClone = yield* clone(beds, {});
        const unsignedCreate = yield* create(spiral, {});
        const firstClone = yield* clone(beds, paired);
        const secondClone = yield* clone(beds, paired);
        const missing = yield* clone(
          { address: "garden/compost", parent: code },
          paired
        );
        const elsewhere = yield* clone(
          { address: "https://gitlab.com/garden/raised-beds", parent: code },
          paired
        );
        const firstCreate = yield* create(spiral, paired);
        const nowhere = yield* create(
          { title: "Herb spiral", parent: path.join(dir, "absent") },
          paired
        );
        const unnamed = yield* create({ title: "...", parent: code }, paired);

        yield* brain.stop;

        expect({
          unsignedClone: unsignedClone.status,
          unsignedCreate: unsignedCreate.status,
          firstClone,
          clonedRepo: existsSync(path.join(cloned, ".git")),
          secondClone,
          missing: missing.status,
          missingLeftBehind: existsSync(path.join(code, "compost")),
          elsewhere: elsewhere.status,
          firstCreate,
          firstCommit: execFileSync("git", ["log", "--format=%s"], {
            cwd: created,
            encoding: "utf-8",
          }).trim(),
          nowhere: nowhere.status,
          unnamed: unnamed.status,
        }).toStrictEqual({
          unsignedClone: 401,
          unsignedCreate: 401,
          firstClone: { status: 200, body: { path: cloned } },
          clonedRepo: true,
          secondClone: {
            status: 409,
            body: {
              code: "folder_exists",
              message: `${cloned} already exists.`,
            },
          },
          missing: 422,
          missingLeftBehind: false,
          elsewhere: 400,
          firstCreate: { status: 200, body: { path: created } },
          firstCommit: "Initial commit",
          nowhere: 404,
          unnamed: 400,
        });
      }).pipe(Effect.scoped),
    BOOT_LIMIT
  );
});
