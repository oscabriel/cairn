import * as Domain from "@alchemy.run/domain";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";

import { ConversationEntryId } from "../src/aggregates/Thread.ts";
import type { ForkPoint } from "../src/aggregates/Thread.ts";
import { Cairn, CairnHandlers } from "../src/Cairn.ts";
import { CairnApi } from "../src/CairnApi.ts";
import {
  CHILD,
  launchSpec,
  P1,
  peerActor,
  subagentOf,
  T1,
} from "./Fixtures.ts";
import {
  actorHeaders,
  calmPorts,
  makeTestPorts,
  TestAuthMiddleware,
} from "./TestPorts.ts";

const world = Cairn.layer(CairnHandlers).pipe(
  Layer.provide(makeTestPorts(calmPorts).layer),
  Layer.provide(Domain.InMemory)
);

const asPeer = { headers: actorHeaders(peerActor) };

const FORK_POINT: ForkPoint = {
  threadId: T1,
  entryId: ConversationEntryId.make(3),
};

const childLaunch = (forkFrom: Option.Option<ForkPoint>) => ({
  threadId: CHILD,
  projectId: P1,
  lineage: Option.some(subagentOf(T1)),
  launch: launchSpec({
    modeCeiling: "auto",
    permissions: { mode: "auto", allow: [] },
  }),
  initialPrompt: Option.none(),
  doneWhen: Option.none(),
  forkFrom,
});

describe("a forked launch", () => {
  it.live(
    "is refused to a peer brain, which may launch the same child without a fork",
    () =>
      CairnApi.clientInProcess.pipe(
        Effect.flatMap((cairn) =>
          Effect.gen(function* () {
            const forked = yield* Effect.flip(
              cairn.RequestLaunch(childLaunch(Option.some(FORK_POINT)), asPeer)
            );
            const plain = yield* Effect.exit(
              cairn.RequestLaunch(childLaunch(Option.none()), asPeer)
            );

            expect({
              forked: forked._tag === "Forbidden" ? forked.reason : forked._tag,
              plain: plain._tag,
            }).toStrictEqual({ forked: "peer_scope", plain: "Success" });
          })
        ),
        Effect.provide(TestAuthMiddleware),
        Effect.scoped,
        Effect.provide(world)
      )
  );
});
