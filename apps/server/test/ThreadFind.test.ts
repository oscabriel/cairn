import { mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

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

const FIND_LIMIT = testLimit(120_000);

const Window = Schema.Struct({
  entriesOffset: Schema.Finite,
  activeEntries: Schema.Finite,
});

const Found = Schema.Struct({
  total: Schema.Finite,
  matches: Schema.Array(
    Schema.Struct({
      offset: Schema.Finite,
      entryId: Schema.Finite,
      count: Schema.Finite,
    })
  ),
  truncated: Schema.Boolean,
});

describe("finding text across a thread", () => {
  it.live(
    "counts matches in every entry of the thread for a paired device only",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-thread-find-");
        const root = path.join(dir, "project");
        const projectId = ProjectId.make("p-find");
        const threadId = ThreadId.make("t-find");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Find laptop");

        yield* respond(brain, [textTurn("Three raised beds along the fence.")]);
        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId,
              title: Title.make("Garden"),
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

            return yield* postJson(
              `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
              { text: "Plan the raised beds.", requestId: "find-first" },
              bearer(device.token)
            );
          })
        );

        const findUrl = `${brain.server.baseUrl}/api/threads/${threadId}/find?q=${encodeURIComponent("RAISED beds")}`;
        const found = yield* eventually(
          "both turns to be searchable",
          send(findUrl, { headers: bearer(device.token) }).pipe(
            Effect.flatMap((reply) =>
              Schema.decodeUnknownEffect(Found)(reply.body)
            ),
            Effect.orElseSucceed(() => ({
              total: 0,
              matches: [],
              truncated: false,
            }))
          ),
          (result) => result.total === 2
        );
        const anonymous = yield* send(findUrl);
        const blank = yield* send(
          `${brain.server.baseUrl}/api/threads/${threadId}/find?q=%20`,
          { headers: bearer(device.token) }
        );

        const historyUrl = `${brain.server.baseUrl}/api/threads/${threadId}/history`;
        const windowOf = (search: string) =>
          send(`${historyUrl}${search}`, {
            headers: bearer(device.token),
          }).pipe(
            Effect.flatMap((reply) =>
              Schema.decodeUnknownEffect(Window)(reply.body)
            )
          );
        const whole = yield* windowOf("");
        const end = String(whole.activeEntries);
        const onePage = yield* windowOf(`?beforeOffset=${end}&limit=1`);
        const throughFirst = yield* windowOf(
          `?beforeOffset=${end}&limit=1&through=0`
        );

        yield* brain.stop;

        expect({
          pages: [onePage.entriesOffset, throughFirst.entriesOffset],
          counts: found.matches.map(({ count }) => count),
          ordered:
            (found.matches[0]?.offset ?? 0) < (found.matches[1]?.offset ?? 0),
          anonymous: anonymous.status,
          blank: blank.body,
        }).toStrictEqual({
          pages: [whole.activeEntries - 1, 0],
          counts: [1, 1],
          ordered: true,
          anonymous: 401,
          blank: { total: 0, matches: [], truncated: false },
        });
      }).pipe(Effect.scoped),
    FIND_LIMIT
  );
});
