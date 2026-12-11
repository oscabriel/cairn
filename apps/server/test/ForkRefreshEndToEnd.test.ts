import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  ConversationEntryId,
  ForkEntry,
} from "@cairn/domain/aggregates/Thread";
import type { LaunchSpec, ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import type { Message } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "@effect/vitest";
import { Array as Arr, Effect, Option, Predicate } from "effect";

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
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const ids = {
  projectId: ProjectId.make("p-e2e-fork-refresh"),
  earlier: ThreadId.make("t-e2e-fork-earlier"),
  forked: ThreadId.make("t-e2e-fork-forked"),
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

const textOf = (message: Message): string => {
  if (message.role === "system") {
    return "";
  }

  if (Predicate.isString(message.content)) {
    return message.content;
  }

  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
};

const SAID_KINDS: ReadonlySet<string> = new Set(["cairn.user", "pi.assistant"]);

const said = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    SAID_KINDS.has(entry.kind)
      ? [[entry.kind, (entry.model ?? []).map(textOf).join("\n")] as const]
      : []
  );

const answers = (entries: ReadonlyArray<EntryRecord>) =>
  entries.filter((entry) => entry.kind === "pi.assistant").length;

const transcriptOf = (brain: Brain, threadId: ThreadId) =>
  brain.pi.readEntries(threadId).pipe(Effect.orElseSucceed(() => []));

const answered = (brain: Brain, threadId: ThreadId, count: number) =>
  eventually(
    `${threadId} to hold ${String(count)} answers`,
    transcriptOf(brain, threadId),
    (entries) => answers(entries) >= count
  );

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const threadOf = (detail: ThreadDetail | null): Option.Option<ThreadRecord> =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const launchedIn = (api: CairnClient, threadId: ThreadId) =>
  eventually(
    `${threadId} to launch`,
    api.ThreadDetailView.get(threadId).pipe(Effect.map(threadOf)),
    (thread) =>
      Option.exists(
        thread,
        (found) => found.launched || found.run.activity === "failed"
      )
  );

const entryBeforeSecondMessage = (entries: ReadonlyArray<EntryRecord>) => {
  const messages = entries.flatMap((entry, index) =>
    entry.kind === "cairn.user" ? [index] : []
  );

  return Option.getOrThrow(
    Option.flatMap(Arr.get(messages, 1), (index) => Arr.get(entries, index - 1))
  );
};

describe("a project thread refreshed from a fork of its conversation, end to end", () => {
  it.live(
    "gives the new project thread only the turns before the chosen message, lists the old one as earlier, and carries on from the fork",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-fork-refresh-");
        const root = path.join(dir, "project");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Fork laptop");
        const sendTo = (threadId: ThreadId, text: string) =>
          postJson(
            `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
            { text },
            bearer(device.token)
          );

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId: ids.projectId,
              title: Title.make("Forked refreshes"),
              root,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              { threadId: ids.earlier, projectId: ids.projectId, launch },
              { consistency: "strong" }
            );
          })
        );
        yield* harnessIdle(brain, ids.earlier);
        yield* respond(brain, [
          textTurn("The first answer."),
          textTurn("The second answer."),
        ]);
        yield* sendTo(ids.earlier, "The first question.");
        yield* answered(brain, ids.earlier, 1);
        yield* harnessIdle(brain, ids.earlier);
        yield* sendTo(ids.earlier, "The second question.");

        const earlierEntries = yield* answered(brain, ids.earlier, 2);
        const forkAt = entryBeforeSecondMessage(earlierEntries);

        yield* harnessIdle(brain, ids.earlier);

        const refreshed = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.RefreshProjectThread(
              {
                projectId: ids.projectId,
                replaces: ids.earlier,
                threadId: ids.forked,
                launch,
                forkFrom: Option.some(
                  ForkEntry.make({
                    entryId: ConversationEntryId.make(forkAt.id),
                  })
                ),
              },
              { consistency: "strong" }
            );

            return yield* launchedIn(api, ids.forked);
          })
        );
        const forkedEntries = yield* transcriptOf(brain, ids.forked);
        const earlier = yield* withApi(brain, device.token, (api) =>
          api.EarlierThreadsQuery({ projectId: ids.projectId })
        );

        yield* respond(brain, [textTurn("An answer after the fork.")]);
        yield* sendTo(ids.forked, "A question after the fork.");

        const carriedOn = yield* answered(brain, ids.forked, 2);

        yield* brain.stop;

        expect({
          refreshed: Option.map(refreshed, (thread) => ({
            launched: thread.launched,
            forkFrom: thread.forkFrom,
          })),
          forked: said(forkedEntries),
          earlierStill: said(earlierEntries).length,
          earlier: earlier.entries.map((thread) => thread.threadId),
          carriedOn: said(carriedOn),
        }).toStrictEqual({
          refreshed: Option.some({
            launched: true,
            forkFrom: Option.some({
              threadId: ids.earlier,
              entryId: forkAt.id,
            }),
          }),
          forked: [
            ["cairn.user", "The first question."],
            ["pi.assistant", "The first answer."],
          ],
          earlierStill: 4,
          earlier: [ids.earlier],
          carriedOn: [
            ["cairn.user", "The first question."],
            ["pi.assistant", "The first answer."],
            ["cairn.user", "A question after the fork."],
            ["pi.assistant", "An answer after the fork."],
          ],
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
