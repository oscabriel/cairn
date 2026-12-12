import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { BRAIN_KEY, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { SCRATCH_PROJECT_ID } from "../src/model/BootSeed.ts";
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

const DELETE_LIMIT = testLimit(120_000);

const OLD_SCRATCH = ThreadId.make("t-e2e-delete-old");

const NEW_SCRATCH = ThreadId.make("t-e2e-delete-new");

const scratchLaunch = {
  title: Option.some(Title.make("Scratch")),
  model: Option.some(FAUX_MODEL),
  workspace: { _tag: "ScratchDir" as const, path: Option.none() },
  modeCeiling: "full-access" as const,
  permissions: { mode: "full-access" as const, allow: [] },
  budget: NO_LIMIT_BUDGET,
};

const folderOf = (detail: ThreadDetail | null): Option.Option<string> =>
  detail !== null &&
  detail.thread._tag === "Thread" &&
  detail.thread.launched &&
  detail.thread.workspace._tag === "ScratchDir"
    ? detail.thread.workspace.path
    : Option.none();

describe("deleting a scratch thread end to end", () => {
  it.live(
    "removes the old thread's folder with its files, answers 404 for its history and keeps the new one",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delete-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });

        yield* Effect.addFinalizer(() => brain.stop);

        const device = yield* pairDevice(brain, "Delete laptop");
        const historyStatus = (threadId: ThreadId) =>
          send(`${brain.server.baseUrl}/api/threads/${threadId}/history`, {
            headers: bearer(device.token),
          }).pipe(Effect.map((reply) => reply.status));

        yield* respond(brain, [textTurn("Here is the answer.")]);

        const folder = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* eventually(
              "the scratch project to reach the sidebar",
              api.ShellSidebarView.get(BRAIN_KEY),
              (shown) =>
                shown !== null &&
                shown.rows.some((row) => row.projectId === SCRATCH_PROJECT_ID)
            );
            yield* api.LaunchScratchThread({
              threadId: OLD_SCRATCH,
              projectId: SCRATCH_PROJECT_ID,
              launch: scratchLaunch,
            });

            return yield* eventually(
              "the old scratch thread to launch with a folder",
              api.ThreadDetailView.get(OLD_SCRATCH),
              (detail) => Option.isSome(folderOf(detail))
            ).pipe(Effect.map(folderOf));
          })
        );

        const sent = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${OLD_SCRATCH}/messages`,
          { text: "What is in this folder?" },
          bearer(device.token)
        );

        yield* eventually(
          "the old scratch thread's turn to end",
          brain.pi.waitForIdle(OLD_SCRATCH).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false)
          ),
          (idle) => idle
        );

        const scratchFolder = Option.getOrElse(folder, () => "");

        writeFileSync(path.join(scratchFolder, "notes.txt"), "kept work");

        const before = {
          folder: existsSync(scratchFolder),
          history: yield* historyStatus(OLD_SCRATCH),
        };

        const after = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.DeleteThread({
              projectId: SCRATCH_PROJECT_ID,
              threadId: OLD_SCRATCH,
            });
            yield* api.LaunchScratchThread({
              threadId: NEW_SCRATCH,
              projectId: SCRATCH_PROJECT_ID,
              launch: scratchLaunch,
            });
            yield* eventually(
              "the old scratch folder to be removed",
              Effect.sync(() => existsSync(scratchFolder)),
              (exists) => !exists
            );

            const sidebar = yield* eventually(
              "the new scratch thread to replace the old one in the sidebar",
              api.ShellSidebarView.get(BRAIN_KEY),
              (shown) =>
                shown !== null &&
                shown.threads.some(
                  (thread) => thread.threadId === NEW_SCRATCH
                ) &&
                !shown.threads.some((thread) => thread.threadId === OLD_SCRATCH)
            );
            const detail = yield* eventually(
              "the old scratch thread to leave its detail view",
              api.ThreadDetailView.get(OLD_SCRATCH),
              (shown) => shown?.thread._tag !== "Thread"
            );

            return {
              threads: (sidebar?.threads ?? [])
                .map((thread) => thread.threadId)
                .filter(
                  (threadId) =>
                    threadId === OLD_SCRATCH || threadId === NEW_SCRATCH
                ),
              detail: detail?.thread._tag ?? "none",
              history: yield* historyStatus(OLD_SCRATCH),
              newHistory: yield* historyStatus(NEW_SCRATCH),
            };
          })
        );

        expect({ sent: sent.status, before, after }).toStrictEqual({
          sent: 202,
          before: { folder: true, history: 200 },
          after: {
            threads: [NEW_SCRATCH],
            detail: "Absent",
            history: 404,
            newHistory: 200,
          },
        });
      }).pipe(Effect.scoped),
    DELETE_LIMIT
  );
});
