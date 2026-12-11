import { mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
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
});
