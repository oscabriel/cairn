import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";

import {
  ClearHandFolder,
  Hand,
  HandAlreadyRemoved,
  HandExists,
  HandFolderCleared,
  HandFolderSet,
  HandNameTaken,
  HandNotFound,
  HandRegistered,
  HandRemoved,
  HandStatusRecorded,
  HandUnverified,
  HandUpdated,
  RecordHandStatus,
  RegisterHand,
  RemoveHand,
  SeedHand,
  SetHandFolder,
  UpdateHand,
} from "../src/aggregates/Hand.ts";
import { Project, ProjectAdded } from "../src/aggregates/Project.ts";
import { Thread } from "../src/aggregates/Thread.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import type {
  HandConfig,
  HandFolderInfo,
  HandReport,
} from "../src/HandStatus.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import { HandName, HandPath } from "../src/Types.ts";
import {
  handLabelOf,
  handMachinesOf,
  MachinesView,
} from "../src/views/MachinesView.ts";
import {
  CHILD,
  deviceActor,
  launchRequestedBy,
  P1,
  P2,
  peerActor,
  R1,
  requestLaunch,
  runSettled,
  runStarted,
  STORY_START,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const MAC = HandName.make("mac");

const hand = Hand.ref(MAC);

const config: HandConfig = {
  host: "mbp-14",
  runtime: "/opt/bun",
  agent: "/opt/codex",
  home: ".cairn-hand",
};

const moved: HandConfig = { ...config, host: "mbp-15" };

const found: HandFolderInfo = {
  folder: HandPath.make("/Users/u/cairn"),
  isGit: true,
  branch: Option.some("main"),
};

const reportOf = (reach: HandReport["reach"]): HandReport => ({
  reach,
  detail: Option.none(),
  system: Option.none(),
  runtime: reach === "reachable" ? "ready" : "unknown",
  agent: {
    provider: "codex",
    state: reach === "reachable" ? "ready" : "unknown",
    version: Option.none(),
  },
});

const asDevice = Story.provide(CurrentActor, deviceActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const registered = new HandRegistered({ title: "My Mac", config });

const register = (reach: HandReport["reach"]) =>
  new RegisterHand({
    hand: MAC,
    title: "My Mac",
    config,
    report: reportOf(reach),
  });

const seed = new SeedHand({ hand: MAC, title: "mac", config: moved });

const remove = new RemoveHand({ hand: MAC });

describe(Hand, () => {
  it.effect("takes up a hand from brain.json once, and never again", () => {
    const { story } = cairnStory();

    return story(
      Story.when(new SeedHand({ hand: MAC, title: "mac", config })),
      committed(hand, new HandRegistered({ title: "mac", config })),
      Story.state(hand, (state) => {
        expect(state).toMatchObject({
          _tag: "Registered",
          host: "mbp-14",
          status: { reach: "unknown", checkedAt: Option.none() },
        });
      }),
      Story.when(seed),
      committed(hand),
      asDevice,
      Story.when(remove),
      committed(hand, new HandRemoved({})),
      Story.when(seed),
      committed(hand),
      Story.state(hand, { _tag: "Removed", title: "mac" })
    ).pipe(withFrozenClock);
  });

  it.effect("registers only a machine the check reached", () => {
    const { story } = cairnStory();

    return story(
      asDevice,
      Story.when(register("unreachable")),
      Story.rejected(new HandUnverified({ hand: MAC, reach: "unreachable" })),
      Story.when(register("untrusted")),
      Story.rejected(new HandUnverified({ hand: MAC, reach: "untrusted" })),
      Story.when(register("unknown")),
      Story.rejected(new HandUnverified({ hand: MAC, reach: "unknown" })),
      committed(hand),
      Story.when(register("reachable")),
      committed(
        hand,
        registered,
        new HandStatusRecorded({ report: reportOf("reachable") })
      ),
      Story.state(hand, (state) => {
        expect(state).toMatchObject({
          _tag: "Registered",
          status: { reach: "reachable" },
        });
      }),
      Story.when(register("reachable")),
      Story.rejected(new HandExists({ hand: MAC })),
      Story.when(remove),
      committed(hand, new HandRemoved({})),
      Story.when(register("reachable")),
      committed(
        hand,
        registered,
        new HandStatusRecorded({ report: reportOf("reachable") })
      ),
      Story.state(hand, { _tag: "Registered", folders: [] })
    ).pipe(withFrozenClock);
  });

  it.effect(
    "keeps a removed hand's name for the machine it named, at its earlier host",
    () => {
      const { story } = cairnStory();
      const again = (next: HandConfig) =>
        new RegisterHand({
          hand: MAC,
          title: "My Mac",
          config: next,
          report: reportOf("reachable"),
        });

      return story(
        asDevice,
        Story.given(hand, registered, new HandRemoved({})),
        Story.when(again(moved)),
        Story.rejected(new HandNameTaken({ hand: MAC, host: "mbp-14" })),
        committed(hand),
        Story.when(again({ ...config, agent: "/opt/new/codex" })),
        committed(
          hand,
          new HandRegistered({
            title: "My Mac",
            config: { ...config, agent: "/opt/new/codex" },
          }),
          new HandStatusRecorded({ report: reportOf("reachable") })
        ),
        Story.state(hand, { _tag: "Registered", agent: "/opt/new/codex" })
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "keeps a title kept before titles were checked when only the connection changes",
    () => {
      const { story } = cairnStory();
      const kept = `${"Old\nTitle ".repeat(15)}end`;

      return story(
        asDevice,
        Story.given(hand, new HandRegistered({ title: kept, config })),
        Story.when(
          new UpdateHand({
            hand: MAC,
            title: Option.none(),
            config: moved,
            report: Option.some(reportOf("reachable")),
          })
        ),
        committed(
          hand,
          new HandUpdated({ title: kept, config: moved }),
          new HandStatusRecorded({ report: reportOf("reachable") })
        ),
        Story.state(hand, { _tag: "Registered", title: kept })
      ).pipe(withFrozenClock);
    }
  );

  it.effect("renames freely, and points elsewhere only after a check", () => {
    const { story } = cairnStory();
    const update = (next: HandConfig, report: Option.Option<HandReport>) =>
      new UpdateHand({
        hand: MAC,
        title: Option.some("Studio"),
        config: next,
        report,
      });

    return story(
      asDevice,
      Story.given(hand, registered),
      Story.when(update(config, Option.none())),
      committed(hand, new HandUpdated({ title: "Studio", config })),
      Story.when(update(config, Option.none())),
      committed(hand),
      Story.when(update(moved, Option.none())),
      Story.rejected(new HandUnverified({ hand: MAC, reach: "unknown" })),
      Story.when(update(moved, Option.some(reportOf("untrusted")))),
      Story.rejected(new HandUnverified({ hand: MAC, reach: "untrusted" })),
      Story.when(update(moved, Option.some(reportOf("reachable")))),
      committed(
        hand,
        new HandUpdated({ title: "Studio", config: moved }),
        new HandStatusRecorded({ report: reportOf("reachable") })
      )
    ).pipe(withFrozenClock);
  });

  it.effect("drops what a check found once the hand points elsewhere", () => {
    const { story } = cairnStory();

    return story(
      asDevice,
      Story.given(hand, new HandRegistered({ title: "My Mac", config: moved })),
      Story.when(
        new RecordHandStatus({
          hand: MAC,
          config,
          report: reportOf("reachable"),
        })
      ),
      committed(hand),
      Story.when(
        new SetHandFolder({ hand: MAC, projectId: P1, config, found })
      ),
      Story.rejected(new HandUnverified({ hand: MAC, reach: "unknown" }))
    ).pipe(withFrozenClock);
  });

  it.effect(
    "keeps one folder for each project, and forgets them all when removed",
    () => {
      const { story } = cairnStory();
      const other = { ...found, folder: HandPath.make("/Users/u/other") };
      const set = (next: HandFolderInfo) =>
        new SetHandFolder({ hand: MAC, projectId: P1, config, found: next });

      return story(
        asDevice,
        Story.given(hand, registered),
        Story.when(set(found)),
        committed(hand, new HandFolderSet({ projectId: P1, found })),
        Story.when(set(other)),
        committed(hand, new HandFolderSet({ projectId: P1, found: other })),
        Story.state(hand, (state) => {
          expect(state).toMatchObject({
            folders: [{ projectId: P1, folder: other.folder }],
          });
        }),
        Story.when(new ClearHandFolder({ hand: MAC, projectId: P1 })),
        committed(hand, new HandFolderCleared({ projectId: P1 })),
        Story.when(new ClearHandFolder({ hand: MAC, projectId: P1 })),
        committed(hand),
        Story.when(remove),
        committed(hand, new HandRemoved({})),
        Story.when(set(found)),
        Story.rejected(new HandAlreadyRemoved({ hand: MAC }))
      ).pipe(withFrozenClock);
    }
  );

  it.effect("refuses changes to a hand it does not know", () => {
    const { story } = cairnStory();

    return story(
      asDevice,
      Story.when(remove),
      Story.rejected(new HandNotFound({ hand: MAC })),
      Story.when(new ClearHandFolder({ hand: MAC, projectId: P1 })),
      Story.rejected(new HandNotFound({ hand: MAC }))
    ).pipe(withFrozenClock);
  });

  it.effect("refuses a peer brain every change", () => {
    const { story } = cairnStory();
    const refused = Story.rejected(new Forbidden({ reason: "peer_scope" }));

    return story(
      asPeer,
      Story.when(register("reachable")),
      refused,
      Story.given(hand, registered),
      Story.when(
        new UpdateHand({
          hand: MAC,
          title: Option.some("Theirs"),
          config,
          report: Option.none(),
        })
      ),
      refused,
      Story.when(
        new SetHandFolder({ hand: MAC, projectId: P1, config, found })
      ),
      refused,
      Story.when(new ClearHandFolder({ hand: MAC, projectId: P1 })),
      refused,
      Story.when(remove),
      refused
    ).pipe(withFrozenClock);
  });
});

describe(MachinesView, () => {
  it.effect(
    "shows this brain's projects, each hand with its folders, and whether it is busy",
    () => {
      const { story } = cairnStory();
      const placed = launchRequestedBy(
        requestLaunch(CHILD),
        Option.none(),
        Option.none(),
        { _tag: "HandFolder", hand: MAC, folder: found.folder }
      );

      return story(
        Story.given(
          Project.ref(P1),
          new ProjectAdded({
            title: "Cairn",
            root: "/srv/cairn",
            isScratch: false,
          })
        ),
        Story.given(
          Project.ref(P2),
          new ProjectAdded({
            title: "Scratch",
            root: "/srv/s",
            isScratch: true,
          })
        ),
        Story.given(
          hand,
          registered,
          new HandFolderSet({ projectId: P1, found }),
          new HandFolderSet({ projectId: P2, found })
        ),
        Story.given(Thread.ref(CHILD), placed, runStarted(R1)),
        Story.view(MachinesView, BRAIN_KEY, (view) => {
          const [mac] = handMachinesOf(view);

          expect(view.projects).toStrictEqual([
            { projectId: P1, title: "Cairn", root: "/srv/cairn" },
          ]);
          expect(mac).toMatchObject({
            name: MAC,
            title: "My Mac",
            host: "mbp-14",
            busy: true,
            readiness: { _tag: "Unknown", reason: "never_checked" },
            folders: [
              {
                projectId: P1,
                projectTitle: "Cairn",
                folder: found.folder,
                checkedAt: STORY_START,
              },
            ],
          });
          expect(mac?.folders).toHaveLength(1);
          expect(handLabelOf(view, MAC)).toStrictEqual({
            name: MAC,
            title: Option.some("My Mac"),
            standing: "registered",
          });
        }),
        Story.given(Thread.ref(CHILD), runSettled(R1, "completed")),
        Story.given(hand, new HandRemoved({})),
        Story.view(MachinesView, BRAIN_KEY, (view) => {
          expect(handMachinesOf(view)).toStrictEqual([]);
          expect(view.threads).toStrictEqual([
            {
              threadId: CHILD,
              hand: MAC,
              folder: found.folder,
              working: false,
              leftovers: [],
              deleted: false,
            },
          ]);
          expect(handLabelOf(view, MAC)).toStrictEqual({
            name: MAC,
            title: Option.some("My Mac"),
            standing: "removed",
          });
          expect(handLabelOf(view, HandName.make("attic")).standing).toBe(
            "unknown"
          );
        })
      ).pipe(withFrozenClock);
    }
  );
});
