import { once } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";

import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { FauxResponseFactory } from "@earendil-works/pi-ai";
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

const fieldOf = (body: unknown, field: string): unknown =>
  Predicate.hasProperty(body, field) ? body[field] : undefined;

const launch = (
  api: CairnClient,
  ids: { readonly projectId: ProjectId; readonly threadId: ThreadId },
  root: string
) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Resent messages"),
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

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const runIs =
  (api: CairnClient, threadId: ThreadId) =>
  (activity: ThreadRecord["run"]["activity"]) =>
    eventually(
      `${threadId}'s run to be ${activity}`,
      api.ThreadDetailView.get(threadId),
      (detail) =>
        detail !== null &&
        detail.thread._tag === "Thread" &&
        detail.thread.run.activity === activity
    );

const userTextsOf = (brain: Brain, threadId: ThreadId) =>
  brain.pi.readEntries(threadId).pipe(
    Effect.map((entries) =>
      entries
        .filter((entry) => entry.kind === "cairn.user")
        .flatMap((entry) => entry.model ?? [])
        .flatMap((message) => {
          if (message.role !== "user") {
            return [];
          }

          return Predicate.isString(message.content)
            ? [message.content]
            : message.content.flatMap((block) =>
                block.type === "text" ? [block.text] : []
              );
        })
    )
  );

describe("a message sent again with its request id", () => {
  it.live(
    "is admitted once whether it repeats while the thread works or after it settles",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-send-idempotence-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-resend"),
          threadId: ThreadId.make("t-e2e-resend"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Resending laptop");
        const messagesUrl = `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`;
        const auth = bearer(device.token);

        yield* withApi(brain, device.token, (api) => launch(api, ids, root));
        yield* harnessIdle(brain, ids.threadId);

        let modelCalls = 0;
        const answer: FauxResponseFactory = () => {
          modelCalls += 1;

          return textTurn("Heard you.");
        };

        Option.map(brain.faux, (handle) => {
          handle.setResponses([answer, answer, answer]);
        });

        const first = yield* postJson(
          messagesUrl,
          { text: "Count the herons", requestId: "req-resend-heron" },
          auth
        );
        const whileWorking = yield* postJson(
          messagesUrl,
          { text: "Count the herons", requestId: "req-resend-heron" },
          auth
        );

        yield* harnessIdle(brain, ids.threadId);

        const afterSettled = yield* postJson(
          messagesUrl,
          { text: "Count the herons", requestId: "req-resend-heron" },
          auth
        );

        yield* harnessIdle(brain, ids.threadId);

        const another = yield* postJson(
          messagesUrl,
          { text: "Now the egrets", requestId: "req-resend-egret" },
          auth
        );

        yield* harnessIdle(brain, ids.threadId);

        const userTexts = yield* userTextsOf(brain, ids.threadId);
        const calls = modelCalls;

        yield* brain.stop;

        expect({
          replies: [first, whileWorking, afterSettled, another].map((reply) => [
            reply.status,
            fieldOf(reply.body, "requestId"),
          ]),
          userTexts,
          modelCalls: calls,
        }).toStrictEqual({
          replies: [
            [202, "req-resend-heron"],
            [202, "req-resend-heron"],
            [202, "req-resend-heron"],
            [202, "req-resend-egret"],
          ],
          userTexts: ["Count the herons", "Now the egrets"],
          modelCalls: 2,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "continues once whether a Continue repeats while the continued run works or after it settles",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-continue-idempotence-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-recontinue"),
          threadId: ThreadId.make("t-e2e-recontinue"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Continuing laptop");
        const messagesUrl = `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`;
        const auth = bearer(device.token);
        const continueAgain = {
          continue: true,
          requestId: "req-continue-heron",
        };

        yield* withApi(brain, device.token, (api) => launch(api, ids, root));
        yield* harnessIdle(brain, ids.threadId);

        const hold = new EventTarget();
        let continuedCalls = 0;

        Option.map(brain.faux, (handle) => {
          handle.setResponses([
            fauxAssistantMessage("", {
              stopReason: "error",
              errorMessage:
                "invalid_request_error: the model turned this request away",
            }),
            async () => {
              continuedCalls += 1;

              await once(hold, "release");

              return textTurn("Herons strike fast.");
            },
            () => {
              continuedCalls += 1;

              return textTurn("Continued twice.");
            },
          ]);
        });

        yield* postJson(
          messagesUrl,
          { text: "How do herons fish?", requestId: "req-ask-heron" },
          auth
        );
        yield* withApi(brain, device.token, (api) =>
          runIs(api, ids.threadId)("failed")
        );

        const first = yield* postJson(messagesUrl, continueAgain, auth);

        yield* eventually(
          "the continued run to reach the model",
          Effect.sync(() => continuedCalls),
          (count) => count > 0
        );

        const whileWorking = yield* postJson(messagesUrl, continueAgain, auth);

        hold.dispatchEvent(new Event("release"));
        yield* harnessIdle(brain, ids.threadId);
        yield* withApi(brain, device.token, (api) =>
          runIs(api, ids.threadId)("idle")
        );

        const afterSettled = yield* postJson(messagesUrl, continueAgain, auth);
        const fresh = yield* postJson(messagesUrl, { continue: true }, auth);

        yield* harnessIdle(brain, ids.threadId);

        const calls = continuedCalls;

        yield* brain.stop;

        expect({
          replies: [first, whileWorking, afterSettled, fresh].map((reply) => [
            reply.status,
            fieldOf(reply.body, "requestId") ?? fieldOf(reply.body, "code"),
          ]),
          continuedCalls: calls,
        }).toStrictEqual({
          replies: [
            [202, "req-continue-heron"],
            [202, "req-continue-heron"],
            [202, "req-continue-heron"],
            [409, "nothing_to_continue"],
          ],
          continuedCalls: 1,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
