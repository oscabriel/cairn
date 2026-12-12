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

const filler = (mark: string): string =>
  `${"The heron waits by the reeds for the light to turn. ".repeat(1100)}${mark}`;

const launch = (
  api: CairnClient,
  ids: { readonly projectId: ProjectId; readonly threadId: ThreadId },
  root: string
) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Compaction"),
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

const userTextOf = (content: unknown): string =>
  Predicate.isString(content) ? content : JSON.stringify(content ?? null);

describe("/compact end to end", () => {
  it.live(
    "compacts the thread with the instructions given and writes no user message for the command",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-compact-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-compact"),
          threadId: ThreadId.make("t-e2e-compact"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Compaction laptop");
        const messagesUrl = `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`;

        yield* withApi(brain, device.token, (api) => launch(api, ids, root));
        yield* harnessIdle(brain, ids.threadId);

        const summaryPrompts: Array<string> = [];
        const summarize: FauxResponseFactory = (context) => {
          summaryPrompts.push(
            context.messages
              .filter((message) => message.role === "user")
              .map((message) => userTextOf(message.content))
              .join("\n")
          );

          return textTurn("The user read about herons twice.");
        };

        Option.map(brain.faux, (handle) => {
          handle.setResponses([
            textTurn("Read the first."),
            textTurn("Read the second."),
            summarize,
          ]);
        });

        for (const [index, mark] of ["first-heron", "second-heron"].entries()) {
          yield* postJson(
            messagesUrl,
            { text: filler(mark), requestId: `req-compact-${String(index)}` },
            bearer(device.token)
          );
          yield* harnessIdle(brain, ids.threadId);
        }

        const compact = yield* postJson(
          messagesUrl,
          { text: "/compact keep the test names", requestId: "req-compact-go" },
          bearer(device.token)
        );

        const entries = yield* eventually(
          "a compaction entry to land",
          brain.pi.readEntries(ids.threadId),
          (found) => found.some((entry) => entry.kind === "pi.compaction")
        );
        const history = yield* brain.pi.readEntries(ids.threadId);

        yield* brain.stop;

        expect({
          status: compact.status,
          body: compact.body,
          compacted: entries.some((entry) => entry.kind === "pi.compaction"),
          commandWritten: history.some(
            (entry) =>
              entry.kind === "cairn.user" &&
              JSON.stringify(entry.model ?? []).includes("/compact")
          ),
          sawInstructions: summaryPrompts.some((prompt) =>
            prompt.includes("keep the test names")
          ),
        }).toStrictEqual({
          status: 202,
          body: { accepted: true, requestId: "req-compact-go" },
          compacted: true,
          commandWritten: false,
          sawInstructions: true,
        });
      }),
    E2E_LIMIT
  );
});
