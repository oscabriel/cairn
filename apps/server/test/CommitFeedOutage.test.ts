import { mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { vi } from "vitest";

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
import { tempDir, testLimit } from "./TestKit.ts";

const OUTAGE_LIMIT = testLimit(60_000);

const OUTAGE = testLimit(1500);

const projectId = ProjectId.make("p-feed-outage");

const threadId = ThreadId.make("t-feed-outage");

const runOf = (detail: ThreadDetail | null) =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread.run)
    : Option.none();

const activityIs = (activity: string) => (detail: ThreadDetail | null) =>
  Option.exists(runOf(detail), (run) => run.activity === activity);

const spentOf = (detail: ThreadDetail | null): number =>
  detail !== null && detail.thread._tag === "Thread"
    ? detail.thread.spent.tokens
    : 0;

describe("a run that ends while the domain takes no commands", () => {
  it.live(
    "is recorded once the domain answers again, without a restart, and is paid for once",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-feed-outage-");
        const root = path.join(dir, "project");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Outage laptop");
        const gate = Promise.withResolvers<undefined>();

        Option.map(brain.faux, (handle) => {
          handle.setResponses([
            async () => {
              await gate.promise;

              return textTurn("Done.");
            },
          ]);
        });

        const seen = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId,
              title: Title.make("Outage"),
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
            yield* postJson(
              `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
              { text: "Go on.", requestId: "outage-turn" },
              bearer(device.token)
            );
            yield* eventually(
              "the run to start",
              api.ThreadDetailView.get(threadId),
              activityIs("working")
            );

            const outage = vi
              .spyOn(brain.access, "run")
              .mockReturnValue(Effect.die("the domain is away"));

            gate.resolve(undefined);
            yield* brain.pi.waitForIdle(threadId);
            yield* Effect.sleep(OUTAGE);
            outage.mockRestore();

            const during = yield* api.ThreadDetailView.get(threadId);
            const rested = yield* eventually(
              "the finished run to be recorded",
              api.ThreadDetailView.get(threadId),
              activityIs("idle"),
              testLimit(15_000)
            );

            return { during, rested };
          })
        );
        const paid = spentOf(seen.rested);

        yield* brain.stop;

        const again = yield* bootBrain({ dataDir: path.join(dir, "brain") });

        yield* Effect.sleep(OUTAGE);

        const after = yield* withApi(again, device.token, (api) =>
          api.ThreadDetailView.get(threadId)
        );

        yield* again.stop;

        expect({
          during: activityIs("working")(seen.during),
          rested: activityIs("idle")(seen.rested),
          priced: paid > 0,
          restedAfterRestart: activityIs("idle")(after),
          paidOnce: spentOf(after) === paid,
        }).toStrictEqual({
          during: true,
          rested: true,
          priced: true,
          restedAfterRestart: true,
          paidOnce: true,
        });
      }).pipe(Effect.scoped),
    OUTAGE_LIMIT
  );
});
