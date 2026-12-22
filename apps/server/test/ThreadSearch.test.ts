import { mkdirSync } from "node:fs";
import path from "node:path";

import { RequestLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import { CurrentActor } from "@cairn/domain/Auth";
import { BrainId, DeviceId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { PairRequest } from "@cairn/domain/wire/Access";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Layer, Option, Schema } from "effect";

import { peerToken } from "../src/auth/Tokens.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import {
  snippetOf,
  ThreadSearch,
  ThreadSearchBounds,
} from "../src/rim/ThreadSearch.ts";
import type { CairnClient } from "./EndToEndKit.ts";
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

const SEARCH_LIMIT = testLimit(120_000);

const PEER_SECRET = "thread-search-peer-secret-0123456789abcdef";

const PEER_BRAIN = "brain-thread-search-peer";

const SHED = ThreadId.make("t-search-shed");

const NOTES = ThreadId.make("t-search-notes");

const PROBE = ThreadId.make("t-search-peer-probe");

const Hit = Schema.Struct({
  threadId: Schema.String,
  projectId: Schema.String,
  title: Schema.NullOr(Schema.String),
  projectTitle: Schema.NullOr(Schema.String),
  titleMatch: Schema.Boolean,
  message: Schema.NullOr(
    Schema.Struct({
      entryId: Schema.Finite,
      offset: Schema.Finite,
      source: Schema.String,
      snippet: Schema.String,
      matchingMessages: Schema.Finite,
    })
  ),
});

const Found = Schema.Struct({
  hits: Schema.Array(Hit),
  partial: Schema.Boolean,
});

const decodeFound = Schema.decodeUnknownEffect(Found);

const Matches = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({ offset: Schema.Finite, entryId: Schema.Finite })
  ),
});

const launchOf = (title: string) => ({
  title: Option.some(Title.make(title)),
  model: Option.some(FAUX_MODEL),
  workspace: {
    _tag: "ProjectCheckout" as const,
    branch: Option.none(),
    path: Option.none(),
  },
  modeCeiling: "full-access" as const,
  permissions: { mode: "full-access" as const, allow: [] },
  budget: NO_LIMIT_BUDGET,
});

const addProject = (
  api: CairnClient,
  dir: string,
  projectId: ProjectId,
  title: string,
  threadId: ThreadId,
  threadTitle: string
) =>
  Effect.gen(function* () {
    const root = path.join(dir, projectId);

    mkdirSync(root);
    yield* api.AddProject({
      projectId,
      title: Title.make(title),
      root,
      isScratch: false,
    });
    yield* api.LaunchProjectThread({
      threadId,
      projectId,
      launch: launchOf(threadTitle),
    });
  });

describe("searching every thread's messages", () => {
  it.live(
    "ranks a title match first, then a message match with its snippet and offset, within its limit and budget, keeps to one project when asked, and shows a peer only its own threads",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-thread-search-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Search laptop");
        const searchUrl = (query: string, limit = "") =>
          `${brain.server.baseUrl}/api/search/threads?q=${encodeURIComponent(query)}${limit}`;

        yield* respond(brain, [
          textTurn(
            "Three raised beds along the fence. The shed tablet has a flaky login again, so sign in twice."
          ),
        ]);
        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* addProject(
              api,
              dir,
              ProjectId.make("p-search-garden"),
              "Garden",
              SHED,
              "Shed tablet"
            );
            yield* addProject(
              api,
              dir,
              ProjectId.make("p-search-workshop"),
              "Workshop",
              NOTES,
              "Flaky login notes"
            );

            return yield* postJson(
              `${brain.server.baseUrl}/api/threads/${SHED}/messages`,
              { text: "Plan the raised beds.", requestId: "search-first" },
              bearer(device.token)
            );
          })
        );

        const found = yield* eventually(
          "the reply to be searchable",
          send(searchUrl("FLAKY login"), {
            headers: bearer(device.token),
          }).pipe(
            Effect.flatMap((reply) => decodeFound(reply.body)),
            Effect.orElseSucceed(() => ({ hits: [], partial: true }))
          ),
          (result) => result.hits.some((hit) => hit.message !== null)
        );
        const shedFind = yield* send(
          `${brain.server.baseUrl}/api/threads/${SHED}/find?q=${encodeURIComponent("flaky login")}`,
          { headers: bearer(device.token) }
        ).pipe(
          Effect.flatMap((reply) =>
            Schema.decodeUnknownEffect(Matches)(reply.body)
          )
        );
        const limited = yield* send(searchUrl("flaky login", "&limit=1"), {
          headers: bearer(device.token),
        }).pipe(Effect.flatMap((reply) => decodeFound(reply.body)));

        const code = yield* brain.server.authGate.issuePairingCode();
        const pairing = yield* Schema.decodeEffect(PairRequest)({
          code: code.code,
          label: "Peer",
          peer: {
            brainId: PEER_BRAIN,
            name: "Peer",
            baseUrl: "http://127.0.0.1:9",
            secret: PEER_SECRET,
          },
        });

        yield* brain.server.authGate.pair(pairing, Option.none());
        yield* brain.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads
              .send(
                new RequestLaunch({
                  threadId: PROBE,
                  projectId: ProjectId.make("p-search-garden"),
                  lineage: Option.some({
                    parentThreadId: SHED,
                    rootThreadId: SHED,
                    relation: "subagent",
                  }),
                  launch: launchOf("Peer flaky login probe"),
                  initialPrompt: Option.none(),
                  doneWhen: Option.none(),
                  forkFrom: Option.none(),
                })
              )
              .pipe(
                Effect.provideService(CurrentActor, {
                  _tag: "PeerBrain",
                  brainId: BrainId.make(PEER_BRAIN),
                })
              );
          })
        );

        const peerHeaders = bearer(peerToken(PEER_BRAIN, PEER_SECRET));
        const peerFound = yield* eventually(
          "the peer's thread to be listed",
          send(searchUrl("flaky login"), { headers: peerHeaders }).pipe(
            Effect.flatMap((reply) => decodeFound(reply.body))
          ),
          (result) => result.hits.length > 0
        );
        const deviceAfter = yield* eventually(
          "the device to see every thread",
          send(searchUrl("flaky login"), {
            headers: bearer(device.token),
          }).pipe(Effect.flatMap((reply) => decodeFound(reply.body))),
          (result) => result.hits.length === 3
        );
        const anonymous = yield* send(searchUrl("flaky login"));
        const tooShort = yield* send(searchUrl(" f "), {
          headers: bearer(device.token),
        });
        const searchIn = (project: Option.Option<ProjectId>, limit: number) =>
          Effect.gen(function* () {
            const threads = yield* ThreadSearch;

            return yield* threads.search(
              { _tag: "Device", deviceId: DeviceId.make(device.deviceId) },
              { query: "flaky login", limit, project }
            );
          }).pipe(
            Effect.provide(
              ThreadSearch.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    Layer.succeed(DomainAccess, brain.access),
                    Layer.succeed(PiHarness, brain.pi)
                  )
                )
              )
            )
          );
        const search = searchIn(Option.none(), 20);
        const gardenOnly = yield* searchIn(
          Option.some(ProjectId.make("p-search-garden")),
          1
        );
        const workshopOnly = yield* searchIn(
          Option.some(ProjectId.make("p-search-workshop")),
          20
        );
        const outOfTime = yield* search.pipe(
          Effect.provideService(ThreadSearchBounds, {
            threads: 200,
            entriesPerThread: 5000,
            budget: Duration.zero,
          })
        );
        const newestOnly = yield* search.pipe(
          Effect.provideService(ThreadSearchBounds, {
            threads: 1,
            entriesPerThread: 5000,
            budget: Duration.seconds(30),
          })
        );

        yield* brain.stop;

        const shedHit = found.hits.find((hit) => hit.threadId === SHED);

        expect({
          order: found.hits.map((hit) => [hit.threadId, hit.titleMatch]),
          shed: {
            projectTitle: shedHit?.projectTitle,
            source: shedHit?.message?.source,
            snippetHasPhrase: /flaky login/iu.test(
              shedHit?.message?.snippet ?? ""
            ),
            at: [shedHit?.message?.offset, shedHit?.message?.entryId],
          },
          notesMessage: found.hits[0]?.message ?? null,
          partial: found.partial,
          limited: limited.hits.map((hit) => hit.threadId),
          peer: peerFound.hits.map((hit) => hit.threadId),
          device: deviceAfter.hits.map((hit) => hit.threadId).toSorted(),
          anonymous: anonymous.status,
          tooShort: tooShort.status,
          outOfTime: {
            threads: outOfTime.hits.map((hit) => hit.threadId).toSorted(),
            messages: outOfTime.hits.filter((hit) => Option.isSome(hit.message))
              .length,
            partial: outOfTime.partial,
          },
          newestOnly: newestOnly.partial,
          gardenOnly: gardenOnly.hits.map((hit) => hit.threadId),
          workshopOnly: workshopOnly.hits.map((hit) => hit.threadId),
        }).toStrictEqual({
          order: [
            [NOTES, true],
            [SHED, false],
          ],
          shed: {
            projectTitle: "Garden",
            source: "assistant",
            snippetHasPhrase: true,
            at: [shedFind.matches[0]?.offset, shedFind.matches[0]?.entryId],
          },
          notesMessage: null,
          partial: false,
          limited: [NOTES],
          peer: [PROBE],
          device: [NOTES, PROBE, SHED].toSorted(),
          anonymous: 401,
          tooShort: 400,
          outOfTime: {
            threads: [NOTES, PROBE].toSorted(),
            messages: 0,
            partial: true,
          },
          newestOnly: true,
          gardenOnly: [PROBE],
          workshopOnly: [NOTES],
        });
      }).pipe(Effect.scoped),
    SEARCH_LIMIT
  );

  it("cuts a snippet around the first match on a word boundary", () => {
    const text = `${"Earlier words that only lead up to it. ".repeat(4)}Then the\nflaky   login came back on the shed tablet.`;
    const snippet = snippetOf(text, "Flaky login");

    expect({
      opensCut: snippet.startsWith("…"),
      flat: snippet.includes("flaky login"),
      lead: snippet.indexOf("flaky login") <= 26,
      short: snippetOf("A flaky login.", "flaky login"),
    }).toStrictEqual({
      opensCut: true,
      flat: true,
      lead: true,
      short: "A flaky login.",
    });
  });
});
