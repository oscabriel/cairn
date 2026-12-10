import { mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import {
  MESSAGE_TEXT_MAX_LENGTH,
  NO_LIMIT_BUDGET,
  Title,
} from "@cairn/domain/Types";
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

const textOfLength = (length: number, mark: string): string => {
  const filler = "The heron waits by the reeds for the light to turn. ";

  return `${filler.repeat(Math.ceil(length / filler.length)).slice(0, length - mark.length - 1)} ${mark}`;
};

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
      title: Title.make("Long messages"),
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

describe("long messages end to end", () => {
  it.live(
    "accepts a message up to the turn limit whole and refuses a longer one by naming the limit",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-long-messages-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-long"),
          threadId: ThreadId.make("t-e2e-long"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Long message laptop");
        const messagesUrl = `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`;

        yield* withApi(brain, device.token, (api) => launch(api, ids, root));
        yield* harnessIdle(brain, ids.threadId);

        const seen: Array<string> = [];
        const look: FauxResponseFactory = (context) => {
          seen.push(
            JSON.stringify(
              context.messages.filter((message) => message.role === "user")
            )
          );

          return textTurn("Read it all.");
        };

        Option.map(brain.faux, (handle) => {
          handle.setResponses([look, look]);
        });

        const tenThousand = textOfLength(10_000, "end-heron-10000");
        const atLimit = textOfLength(
          MESSAGE_TEXT_MAX_LENGTH,
          "end-heron-limit"
        );
        const overByOne = textOfLength(
          MESSAGE_TEXT_MAX_LENGTH + 1,
          "end-heron-over"
        );
        const seventyThousand = textOfLength(70_000, "end-heron-70000");

        const long = yield* postJson(
          messagesUrl,
          { text: tenThousand, requestId: "req-long-1" },
          bearer(device.token)
        );

        yield* harnessIdle(brain, ids.threadId);

        const full = yield* postJson(
          messagesUrl,
          { text: atLimit, requestId: "req-long-2" },
          bearer(device.token)
        );

        yield* harnessIdle(brain, ids.threadId);

        const over = yield* postJson(
          messagesUrl,
          { text: overByOne, requestId: "req-long-3" },
          bearer(device.token)
        );
        const huge = yield* postJson(
          messagesUrl,
          { text: seventyThousand, mode: "steer", requestId: "req-long-4" },
          bearer(device.token)
        );
        const notText = yield* postJson(
          messagesUrl,
          { text: 7 },
          bearer(device.token)
        );

        const accepted = [long, full].filter(
          (reply) => reply.status === 202
        ).length;

        yield* eventually(
          "the model to see every accepted message",
          Effect.sync(() => seen.length),
          (count) => count >= accepted
        );

        const userTexts = yield* userTextsOf(brain, ids.threadId);

        yield* brain.stop;

        expect({
          lengths: [tenThousand, atLimit, overByOne, seventyThousand].map(
            (text) => text.length
          ),
          long: long.status,
          full: full.status,
          over: [over.status, fieldOf(over.body, "code")],
          huge: [huge.status, fieldOf(huge.body, "code")],
          hugeMessage: fieldOf(huge.body, "message"),
          notText: [notText.status, fieldOf(notText.body, "code")],
          userTexts,
          modelSawLong: seen.some((sent) => sent.includes(tenThousand)),
          modelSawFull: seen.some((sent) => sent.includes(atLimit)),
        }).toStrictEqual({
          lengths: [10_000, 65_536, 65_537, 70_000],
          long: 202,
          full: 202,
          over: [400, "message_too_long"],
          huge: [400, "message_too_long"],
          hugeMessage:
            "This message has 70,000 characters, over the 65,536 a message may hold, so nothing was sent. Shorten it, or attach the long text as a file.",
          notText: [400, "bad_request"],
          userTexts: [tenThousand, atLimit],
          modelSawLong: true,
          modelSawFull: true,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
