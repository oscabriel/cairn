// Render isolation in the mounted app: a recorded stream replayed into the routed thread page must
// not draw the docked composer again, and keystrokes in the composer must not draw the thread page
// again. A component draws again only for an `Update` of its own or a `PropsChanged`, which the
// log records per instance, so the counts are read from the log of the whole app on `TestHost`.

import { readFileSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import {
  BARE_ROW_FIELDS,
  ProjectShell,
  ThreadShell,
} from "@cairn/protocol/Shell";
import { ThreadStreamItem } from "@cairn/protocol/Thread";
import { assert, layer } from "@effect/vitest";
import { DateTime, Effect, Layer, Option, Predicate, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Router } from "effect/ui";
import type { MessageLog } from "effect/ui";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { CairnConnection } from "./connection/Connection.ts";
import { ThreadPageMessage } from "./page/thread/Message.ts";
import { AppRoute } from "./Route.ts";
import { emptySnapshot } from "./TestFixtures.ts";
import { AppComponent } from "./View.ts";

const FRAMES = path.join(
  import.meta.dirname,
  "../../../packages/client-logic/fixtures/transcripts/streaming-tools.frames.json"
);

const frames = Schema.decodeUnknownSync(
  Schema.Array(Schema.toCodecJson(ThreadStreamItem))
)(JSON.parse(readFileSync(FRAMES, "utf-8")));

const threadId = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a0001");

const projectId = ProjectId.make("prj_cairn");

const created = DateTime.makeUnsafe("2026-10-22T11:00:00Z");

const project = ProjectShell.make({
  id: projectId,
  title: "cairn",
  kind: "folder",
  workspaceRoot: "/home/owner/Developer/projects/cairn",
  repository: Option.none(),
  defaultModel: Option.none(),
  projectThreadId: Option.none(),
  createdAt: created,
  updatedAt: created,
});

const row = ThreadShell.make({
  id: threadId,
  projectId,
  title: "Run ls, then read the README",
  provider: "opencode-go",
  modelId: "claude-haiku-5-5",
  thinkingLevel: "medium",
  runtimeMode: "full-access",
  branch: Option.none(),
  worktreePath: Option.none(),
  activity: "running",
  activeRunId: Option.none(),
  latestRunRequestedAt: Option.none(),
  latestRunStartedAt: Option.none(),
  latestRunCompletedAt: Option.none(),
  queueLength: 0,
  lastError: Option.none(),
  lastErrorClass: Option.none(),
  usageLimitResetAt: Option.none(),
  waitingFor: "none",
  pendingRuntimeRequest: Option.none(),
  latestVisibleMessage: Option.none(),
  latestUserMessageAt: Option.some(created),
  createdAt: created,
  updatedAt: created,
  archivedAt: Option.none(),
  settledOverride: Option.none(),
  settledAt: Option.none(),
  unsettledAt: Option.none(),
  snoozedUntil: Option.none(),
  snoozedAt: Option.none(),
  pinnedAt: Option.none(),
  pinOrderKey: Option.none(),
  activeOrderKey: Option.none(),
  autoSettleDisabledAt: Option.none(),
  lastVisitedAt: Option.none(),
  ...BARE_ROW_FIELDS,
});

const AppTest = Layer.mergeAll(
  Router.memory({
    routes: AppRoute,
    url: AppRoute.Thread.href({ params: { threadId } }),
  }),
  KeyValueStore.layerMemory,
  CairnConnection.layerDisconnected
).pipe(Layer.provideMerge(TestHost.layer()));

/** The root's props on the thread's route, the boot shell holding its project and row. */
const props = Effect.map(Router.props(AppRoute), ({ route }) => ({
  route,
  flags: {
    boot: Option.some({
      shell: { ...emptySnapshot, projects: [project], threads: [row] },
    }),
    outbox: [],
    outboxRead: Option.none(),
    outboxUnread: false,
  },
}));

const PAGE = "/ThreadPage[routed-thread]";

const COMPOSER = "/Composer[composer]";

/** What a thread page Model is stamped with: the stream's epoch and watch. */
const Stamp = Schema.Struct({ epoch: Schema.Int, watch: Schema.Int });

const decodeStamp = Schema.decodeUnknownSync(Stamp);

/** An entry that carries its instance's Model. */
type Modelled = MessageLog.Mounted | MessageLog.Update;

const isModelled = (entry: MessageLog.Entry): entry is Modelled =>
  Predicate.isTagged(entry, "Mounted") || Predicate.isTagged(entry, "Update");

/** An entry about an instance drawing again: its own update, or new props. */
const isRedraw = (
  entry: MessageLog.Entry
): entry is MessageLog.Update | MessageLog.PropsChanged =>
  Predicate.isTagged(entry, "Update") ||
  Predicate.isTagged(entry, "PropsChanged");

/** The newest entry, about the instance whose path ends `at`, that carries its Model. */
const latestModel = (
  log: ReadonlyArray<MessageLog.Entry>,
  at: string
): Modelled => {
  const found = log.findLast(
    (entry): entry is Modelled => isModelled(entry) && entry.path.endsWith(at)
  );

  if (found === undefined) {
    throw new Error(`Nothing at ${at} is in the log.`);
  }

  return found;
};

/** How often the instances at `PAGE` and `COMPOSER` drew again in `entries`. */
const redraws = (entries: ReadonlyArray<MessageLog.Entry>) => {
  const counts = { page: 0, composer: 0 };

  for (const entry of entries) {
    if (isRedraw(entry)) {
      if (entry.path.endsWith(PAGE)) {
        counts.page += 1;
      } else if (entry.path.endsWith(COMPOSER)) {
        counts.composer += 1;
      }
    }
  }

  return counts;
};

layer(AppTest, { buildPerTest: true })("the app frame", (it) => {
  it.effect("does not draw the composer again for a streamed thread item", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AppComponent, props);

      const [snapshot, ...items] = frames;

      if (snapshot === undefined) {
        throw new Error("The recorded stream has no snapshot.");
      }

      /** Sends `item` to the routed thread page, stamped as its current stream. */
      const receive = (item: ThreadStreamItem) =>
        Effect.gen(function* () {
          const page = latestModel(play.root.log(), PAGE);
          const stamp = decodeStamp(page.model);
          const instance = play.root.instance(page.instance);

          if (instance === undefined) {
            throw new Error("The thread page is not live.");
          }

          const sent = yield* instance.dispatch(
            ThreadPageMessage.ReceivedThreadItem({ ...stamp, item })
          );

          assert.strictEqual(sent._tag, "Updated");

          yield* TestHost.settle;
        });

      yield* receive(snapshot);

      const before = play.root.log().length;

      for (const item of items) {
        yield* receive(item);
      }

      // The thread page takes each of the 10 items, which proves the stream reached it; the
      // composer neither updates nor sees its props change.
      assert.deepStrictEqual(redraws(play.root.log().slice(before)), {
        page: items.length,
        composer: 0,
      });
      assert.strictEqual(items.length, 10);
      yield* play.expect(Locator.testId("thread-page")).toExist();
    })
  );

  it.effect(
    "does not draw the thread page again for a keystroke in the composer",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AppComponent, props);

        const before = play.root.log().length;

        for (const value of ["h", "he", "hel", "hell", "hello"]) {
          yield* play.type(Locator.testId("composer-editor"), value);
        }

        const counts = redraws(play.root.log().slice(before));

        // The composer takes each key, which proves the keys reached it; the thread page does not.
        assert.strictEqual(counts.page, 0);
        assert.isAtLeast(counts.composer, 5);
      })
  );
});
