import { once } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";

import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";

import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  textTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const ids = {
  projectId: ProjectId.make("p-e2e-failed-run"),
  threadId: ThreadId.make("t-e2e-failed-run"),
};

const ASKED = "Tell me how herons fish.";

const PROVIDER_WORDS =
  "invalid_request_error: the model turned this request away";

const ANSWER = "Herons stand still and strike when a fish comes close.";

const fieldOf = (body: unknown, field: string): unknown =>
  Predicate.hasProperty(body, field) ? body[field] : undefined;

const threadOf = (detail: ThreadDetail | null): Option.Option<ThreadRecord> =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const runOf = (api: CairnClient) =>
  api.ThreadDetailView.get(ids.threadId).pipe(
    Effect.map((detail) => Option.map(threadOf(detail), ({ run }) => run))
  );

const runIs =
  (activity: ThreadRecord["run"]["activity"]) =>
  (run: Option.Option<ThreadRecord["run"]>) =>
    Option.exists(run, (found) => found.activity === activity);

const launch = (api: CairnClient, root: string) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Failed runs"),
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
  });

const harnessIdle = (brain: Brain) =>
  eventually(
    "the thread to go idle in the harness",
    brain.pi.waitForIdle(ids.threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const respondWith = (brain: Brain, steps: ReadonlyArray<FauxResponseStep>) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses([...steps]);
    });
  });

const userTextsIn = (messages: ReadonlyArray<Message>): ReadonlyArray<string> =>
  messages.flatMap((message) => {
    if (message.role !== "user") {
      return [];
    }

    if (Predicate.isString(message.content)) {
      return [message.content];
    }

    return message.content.flatMap((block) =>
      block.type === "text" ? [block.text] : []
    );
  });

const assistantTexts = (brain: Brain) =>
  brain.pi
    .readEntries(ids.threadId)
    .pipe(
      Effect.map((entries) =>
        entries
          .flatMap((entry) => entry.model ?? [])
          .flatMap((message) =>
            message.role === "assistant"
              ? message.content.flatMap((block) =>
                  block.type === "text" ? [block.text] : []
                )
              : []
          )
      )
    );

describe("a failed run end to end", () => {
  it.live(
    "keeps the provider's redacted words on the failed run, continues only a failed turn on { continue: true }, and refuses an archived thread",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-failed-run-");
        const root = path.join(dir, "project");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Failed run laptop");
        const messagesUrl = `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`;
        const post = (body: unknown) =>
          postJson(messagesUrl, body, bearer(device.token));

        yield* withApi(brain, device.token, (api) => launch(api, root));
        yield* harnessIdle(brain);
        yield* respondWith(brain, [
          fauxAssistantMessage("", {
            stopReason: "error",
            errorMessage: `${PROVIDER_WORDS} (key sk-test-0123456789abcdef)`,
          }),
        ]);

        const asked = yield* post({ text: ASKED, requestId: "req-ask-1" });

        const failed = yield* withApi(brain, device.token, (api) =>
          eventually("the run to fail", runOf(api), runIs("failed"))
        );

        const hold = new EventTarget();
        const continuedSaw: Array<ReadonlyArray<string>> = [];

        yield* respondWith(brain, [
          async (context) => {
            continuedSaw.push(userTextsIn(context.messages));

            await once(hold, "release");

            return textTurn(ANSWER);
          },
        ]);

        const continuedReply = yield* post({
          continue: true,
          requestId: "req-continue-1",
        });

        yield* eventually(
          "the continued run to reach the model",
          Effect.sync(() => continuedSaw.length),
          (count) => count > 0
        );

        const whileBusy = yield* post({ text: "", continue: true });

        hold.dispatchEvent(new Event("release"));
        yield* harnessIdle(brain);

        const answered = yield* withApi(brain, device.token, (api) =>
          eventually("the continued run to settle", runOf(api), runIs("idle"))
        );
        const withText = yield* post({ text: "Again", continue: true });
        const afterAnswer = yield* post({ continue: true });
        const replies = yield* assistantTexts(brain);

        yield* respondWith(brain, [
          fauxAssistantMessage("", {
            stopReason: "error",
            errorMessage: PROVIDER_WORDS,
          }),
        ]);
        yield* post({ text: ASKED, requestId: "req-ask-2" });
        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* eventually(
              "the second run to fail",
              runOf(api),
              runIs("failed")
            );
            yield* api.ArchiveProjectThread(
              { projectId: ids.projectId, threadId: ids.threadId },
              { consistency: "strong" }
            );
          })
        );
        yield* harnessIdle(brain);

        const whileArchived = yield* post({ continue: true });

        yield* brain.stop;

        expect({
          asked: asked.status,
          failed: Option.map(failed, (run) => ({
            errorClass: run.errorClass,
            errorDetail: run.errorDetail,
          })),
          continued: [
            continuedReply.status,
            fieldOf(continuedReply.body, "requestId"),
          ],
          continuedSaw,
          whileBusy: [whileBusy.status, fieldOf(whileBusy.body, "code")],
          answered: Option.map(answered, (run) => ({
            errorClass: run.errorClass,
            errorDetail: run.errorDetail,
          })),
          withText: [withText.status, fieldOf(withText.body, "code")],
          afterAnswer: [afterAnswer.status, fieldOf(afterAnswer.body, "code")],
          answeredOnce: replies.filter((text) => text === ANSWER).length,
          whileArchived: [
            whileArchived.status,
            fieldOf(whileArchived.body, "code"),
          ],
        }).toStrictEqual({
          asked: 202,
          failed: Option.some({
            errorClass: Option.some("provider_error"),
            errorDetail: Option.some(`${PROVIDER_WORDS} (key [redacted])`),
          }),
          continued: [202, "req-continue-1"],
          continuedSaw: [[ASKED]],
          whileBusy: [409, "thread_busy"],
          answered: Option.some({
            errorClass: Option.none(),
            errorDetail: Option.none(),
          }),
          withText: [400, "bad_request"],
          afterAnswer: [409, "nothing_to_continue"],
          answeredOnce: 1,
          whileArchived: [409, "thread_archived"],
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
