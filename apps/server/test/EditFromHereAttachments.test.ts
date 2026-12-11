import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  ConversationEntryId,
  ForkEntry,
} from "@cairn/domain/aggregates/Thread";
import type { LaunchSpec } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { FauxResponseFactory } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "@effect/vitest";
import { Array as Arr, Effect, Option, Predicate, Schema } from "effect";

import { UploadUrlResponse } from "../src/routes/AttachmentRoutes.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  send,
  textTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const NOTES = new TextEncoder().encode("# Garden\nnonce egret-31\n");

const ids = {
  garden: ProjectId.make("p-e2e-edit-attach-garden"),
  orchard: ProjectId.make("p-e2e-edit-attach-orchard"),
  earlier: ThreadId.make("t-e2e-edit-attach-earlier"),
  edited: ThreadId.make("t-e2e-edit-attach-edited"),
  elsewhere: ThreadId.make("t-e2e-edit-attach-elsewhere"),
};

const launch: LaunchSpec = {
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
};

const codeOf = (body: unknown): unknown =>
  Predicate.hasProperty(body, "code") ? body.code : undefined;

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const answered = (brain: Brain, threadId: ThreadId, count: number) =>
  eventually(
    `${threadId} to hold ${String(count)} answers`,
    brain.pi.readEntries(threadId).pipe(Effect.orElseSucceed(() => [])),
    (entries) =>
      entries.filter((entry) => entry.kind === "pi.assistant").length >= count
  );

const entryBeforeSecondMessage = (entries: ReadonlyArray<EntryRecord>) => {
  const messages = entries.flatMap((entry, index) =>
    entry.kind === "cairn.user" ? [index] : []
  );

  return Option.getOrThrow(
    Option.flatMap(Arr.get(messages, 1), (index) => Arr.get(entries, index - 1))
  );
};

const addProject = (
  api: CairnClient,
  projectId: ProjectId,
  threadId: ThreadId,
  root: string
) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId,
      title: Title.make("Edited attachments"),
      root,
      isScratch: false,
    });
    yield* api.LaunchProjectThread(
      { threadId, projectId, launch },
      { consistency: "strong" }
    );
  });

describe("a message edited from here with its attachments", () => {
  it.live(
    "is sent from the project thread that replaced the one it was first sent in, and still refused in another project",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-edit-attachments-");
        const gardenRoot = path.join(dir, "garden");
        const orchardRoot = path.join(dir, "orchard");

        mkdirSync(gardenRoot);
        mkdirSync(orchardRoot);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Editing laptop");
        const base = brain.server.baseUrl;
        const sendTo = (threadId: ThreadId, body: unknown) =>
          postJson(
            `${base}/api/threads/${threadId}/messages`,
            body,
            bearer(device.token)
          );

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* addProject(api, ids.garden, ids.earlier, gardenRoot);
            yield* addProject(api, ids.orchard, ids.elsewhere, orchardRoot);
          })
        );
        yield* harnessIdle(brain, ids.earlier);
        yield* harnessIdle(brain, ids.elsewhere);

        const asked = yield* postJson(
          `${base}/api/attachments/upload-url`,
          {
            name: "notes.md",
            mimeType: "text/plain",
            sizeBytes: NOTES.length,
          },
          bearer(device.token)
        );
        const granted = yield* Schema.decodeUnknownEffect(UploadUrlResponse)(
          asked.body
        );

        yield* send(`${base}${granted.uploadPath}`, {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: Buffer.from(NOTES),
        });

        const seen: Array<string> = [];
        const look: FauxResponseFactory = (context) => {
          seen.push(
            JSON.stringify(
              context.messages.filter((message) => message.role === "user")
            )
          );

          return textTurn("Read them.");
        };

        Option.map(brain.faux, (handle) => {
          handle.setResponses([textTurn("Hello there."), look, look]);
        });

        yield* sendTo(ids.earlier, { text: "Hello." });
        yield* answered(brain, ids.earlier, 1);
        yield* harnessIdle(brain, ids.earlier);

        const first = yield* sendTo(ids.earlier, {
          text: "Read these notes.",
          attachments: [granted.attachmentId],
        });
        const earlierEntries = yield* answered(brain, ids.earlier, 2);
        const forkAt = entryBeforeSecondMessage(earlierEntries);

        yield* harnessIdle(brain, ids.earlier);
        yield* withApi(brain, device.token, (api) =>
          api.RefreshProjectThread(
            {
              projectId: ids.garden,
              replaces: ids.earlier,
              threadId: ids.edited,
              launch,
              forkFrom: Option.some(
                ForkEntry.make({
                  entryId: ConversationEntryId.make(forkAt.id),
                })
              ),
            },
            { consistency: "strong" }
          )
        );
        yield* harnessIdle(brain, ids.edited);

        const edited = yield* sendTo(ids.edited, {
          text: "Read these notes closely.",
          attachments: [granted.attachmentId],
        });

        if (edited.status === 202) {
          yield* answered(brain, ids.edited, 2);
          yield* harnessIdle(brain, ids.edited);
        }

        const elsewhere = yield* sendTo(ids.elsewhere, {
          text: "Read these notes too.",
          attachments: [granted.attachmentId],
        });

        yield* brain.stop;

        expect({
          first: first.status,
          edited: edited.status,
          elsewhere: [elsewhere.status, codeOf(elsewhere.body)],
          modelSawNotes: seen.map((text) => text.includes("nonce egret-31")),
        }).toStrictEqual({
          first: 202,
          edited: 202,
          elsewhere: [409, "attachment_unavailable"],
          modelSawNotes: [true, true],
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
