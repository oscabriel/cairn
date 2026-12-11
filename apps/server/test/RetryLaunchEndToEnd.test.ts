import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { BranchName, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { describe, expect, it } from "@effect/vitest";
import { Clock, Effect, Option, Predicate } from "effect";

import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  respond,
  textTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const ids = {
  projectId: ProjectId.make("p-e2e-retry-launch"),
  threadId: ThreadId.make("t-e2e-retry-launch"),
};

const SETUP_COMPLAINT = "lockfile is out of date";

const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf-8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();

const SLOW_SETUP_SECONDS = 2;

const OPENING_WAIT_MS = 10_000;

const repoWithSetup = (root: string, beforeFailing = "") => {
  mkdirSync(path.join(root, ".cairn"), { recursive: true });
  git(root, "init", "--quiet", "--initial-branch", "main");
  writeFileSync(path.join(root, "README"), "hello\n");
  git(root, "add", "README");
  git(root, "commit", "--quiet", "-m", "add README");

  const script = path.join(root, ".cairn", "worktree-setup");

  writeFileSync(
    script,
    `#!/bin/sh\nif [ -f "$CAIRN_PROJECT_ROOT/.ready" ]; then exit 0; fi\n${beforeFailing}echo "${SETUP_COMPLAINT}" >&2\nexit 1\n`
  );
  chmodSync(script, 0o755);
};

const fieldOf = (body: unknown, field: string): unknown =>
  Predicate.hasProperty(body, field) ? body[field] : undefined;

const threadOf = (detail: ThreadDetail | null): Option.Option<ThreadRecord> =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const threadIn = (api: CairnClient) =>
  api.ThreadDetailView.get(ids.threadId).pipe(Effect.map(threadOf));

const launch = (api: CairnClient, root: string) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Retried launches"),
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
          workspace: {
            _tag: "GitWorktree",
            baseRef: BranchName.make("main"),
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
  });

describe("a launch that could not start, end to end", () => {
  it.live(
    "keeps the setup script's output on the failed launch, refuses a send at once, and starts the same thread on Try again",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-retry-launch-");
        const root = path.join(dir, "project");

        repoWithSetup(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Retry laptop");
        const messagesUrl = `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`;
        const post = (body: unknown) =>
          postJson(messagesUrl, body, bearer(device.token));

        const failed = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* launch(api, root);

            return yield* eventually(
              "the launch to fail",
              threadIn(api),
              (thread) =>
                Option.exists(
                  thread,
                  (found) => found.run.activity === "failed"
                )
            );
          })
        );

        const sentAt = yield* Clock.currentTimeMillis;
        const refused = yield* post({ text: "Hello?", requestId: "req-early" });
        const refusedAfter = (yield* Clock.currentTimeMillis) - sentAt;
        const continued = yield* post({ continue: true });

        writeFileSync(path.join(root, ".ready"), "");
        yield* respond(brain, [textTurn("Hello from the worktree.")]);

        const started = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.RetryLaunch(
              { threadId: ids.threadId },
              { consistency: "strong" }
            );

            return yield* eventually(
              "the retried launch to open",
              threadIn(api),
              (thread) => Option.exists(thread, (found) => found.launched)
            );
          })
        );
        const sent = yield* post({ text: "Hello?", requestId: "req-after" });

        yield* brain.stop;

        expect({
          failed: Option.map(failed, (thread) => ({
            launched: thread.launched,
            errorClass: thread.run.errorClass,
            namesTheScript: Option.exists(thread.run.errorDetail, (detail) =>
              detail.includes(SETUP_COMPLAINT)
            ),
          })),
          refused: [refused.status, fieldOf(refused.body, "code")],
          refusedAtOnce: refusedAfter < 5000,
          continued: [continued.status, fieldOf(continued.body, "code")],
          started: Option.map(started, (thread) => ({
            activity: thread.run.activity,
            errorDetail: thread.run.errorDetail,
            worktree:
              thread.workspace._tag === "GitWorktree" &&
              Option.isSome(thread.workspace.path),
          })),
          sent: sent.status,
        }).toStrictEqual({
          failed: Option.some({
            launched: false,
            errorClass: Option.some("unknown"),
            namesTheScript: true,
          }),
          refused: [409, "launch_failed"],
          refusedAtOnce: true,
          continued: [409, "launch_failed"],
          started: Option.some({
            activity: "idle",
            errorDetail: Option.none(),
            worktree: true,
          }),
          sent: 202,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "refuses a send that arrived while the launch was still preparing as soon as the launch fails",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-retry-launch-slow-");
        const root = path.join(dir, "project");

        repoWithSetup(root, `sleep ${SLOW_SETUP_SECONDS}\n`);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Retry laptop");
        const messagesUrl = `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`;

        const preparing = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* launch(api, root);

            return Option.map(
              yield* threadIn(api),
              (thread) => thread.run.activity
            );
          })
        );
        const sentAt = yield* Clock.currentTimeMillis;
        const refused = yield* postJson(
          messagesUrl,
          { text: "Hello?", requestId: "req-while-preparing" },
          bearer(device.token)
        );
        const refusedAfter = (yield* Clock.currentTimeMillis) - sentAt;

        yield* brain.stop;

        expect({
          preparing,
          refused: [refused.status, fieldOf(refused.body, "code")],
          beforeTheOpeningWait: refusedAfter < OPENING_WAIT_MS,
        }).toStrictEqual({
          preparing: Option.some("preparing"),
          refused: [409, "launch_failed"],
          beforeTheOpeningWait: true,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
