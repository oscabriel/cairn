import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { Hand, HandState, ProjectHandFolder } from "../aggregates/Hand.ts";
import { Project } from "../aggregates/Project.ts";
import { Settings } from "../aggregates/Settings.ts";
import { endsTurn, Thread } from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import {
  HandConfig,
  HandReadiness,
  handReadinessOf,
  HandStatus,
} from "../HandStatus.ts";
import {
  BRAIN_KEY,
  BrainSingletonKey,
  ProjectId,
  RunId,
  ThreadId,
} from "../Ids.ts";
import {
  HandName,
  handFolderOf,
  HandPath,
  NonNegativeInt,
  Title,
  WorkspacePath,
} from "../Types.ts";
import type { Workspace } from "../Types.ts";
import { replaceOrAppend } from "./Lines.ts";
import { readBrainWide } from "./ReadAccess.ts";

export const ProjectLocation = Schema.Struct({
  projectId: ProjectId,
  title: Title,
  root: WorkspacePath,
});

export type ProjectLocation = typeof ProjectLocation.Type;

export const HandLine = Schema.Struct({ name: HandName, hand: HandState });

export type HandLine = typeof HandLine.Type;

export const HandThreadLine = Schema.Struct({
  threadId: ThreadId,
  hand: HandName,
  folder: Schema.optionalKey(HandPath),
  working: Schema.Boolean,
  leftovers: Schema.Array(RunId).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  deleted: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false))
  ),
});

export type HandThreadLine = typeof HandThreadLine.Type;

export const Machines = Schema.Struct({
  brainName: Schema.OptionFromNullOr(Title),
  projects: Schema.Array(ProjectLocation),
  hands: Schema.Array(HandLine),
  threads: Schema.Array(HandThreadLine),
});

export type Machines = typeof Machines.Type;

export const HandFolderLine = Schema.Struct({
  ...ProjectHandFolder.fields,
  projectTitle: Title,
});

export type HandFolderLine = typeof HandFolderLine.Type;

export const HandMachine = Schema.Struct({
  name: HandName,
  title: Title,
  ...HandConfig.fields,
  status: HandStatus,
  readiness: HandReadiness,
  folders: Schema.Array(HandFolderLine),
  busy: Schema.Boolean,
  working: NonNegativeInt,
  unconfirmed: NonNegativeInt,
  registeredAt: Schema.DateTimeUtc,
});

export type HandMachine = typeof HandMachine.Type;

export const HandLabel = Schema.Struct({
  name: HandName,
  title: Schema.Option(Title),
  standing: Schema.Literals(["registered", "removed", "unknown"]),
});

export type HandLabel = typeof HandLabel.Type;

const handLineOf = ({ hands }: Machines, name: HandName) =>
  hands.find((line) => line.name === name)?.hand ??
  ({ _tag: "Absent" } as const);

export const handLabelOf = (view: Machines, name: HandName): HandLabel => {
  const hand = handLineOf(view, name);

  switch (hand._tag) {
    case "Absent": {
      return { name, title: Option.none(), standing: "unknown" };
    }
    case "Registered": {
      return { name, title: Option.some(hand.title), standing: "registered" };
    }
    case "Removed": {
      return { name, title: Option.some(hand.title), standing: "removed" };
    }
    default: {
      return hand satisfies never;
    }
  }
};

export const threadsHolding = (
  { threads }: Machines,
  name: HandName
): {
  readonly working: ReadonlyArray<ThreadId>;
  readonly unconfirmed: ReadonlyArray<ThreadId>;
} => {
  const there = threads.filter(({ hand }) => hand === name);

  return {
    working: there
      .filter(({ working }) => working)
      .map((line) => line.threadId),
    unconfirmed: there
      .filter(({ leftovers }) => leftovers.length > 0)
      .map((line) => line.threadId),
  };
};

const holdingCounts = (view: Machines, name: HandName) => {
  const { working, unconfirmed } = threadsHolding(view, name);

  return {
    busy: working.length + unconfirmed.length > 0,
    working: working.length,
    unconfirmed: unconfirmed.length,
  };
};

export const handMachinesOf = (view: Machines): ReadonlyArray<HandMachine> =>
  view.hands.flatMap(({ name, hand }) =>
    hand._tag === "Registered"
      ? [
          {
            name,
            title: hand.title,
            host: hand.host,
            runtime: hand.runtime,
            agent: hand.agent,
            home: hand.home,
            status: hand.status,
            readiness: handReadinessOf(hand.status),
            folders: hand.folders.flatMap((held) =>
              view.projects
                .filter(({ projectId }) => projectId === held.projectId)
                .map(({ title }) => ({ ...held, projectTitle: title }))
            ),
            ...holdingCounts(view, name),
            registeredAt: hand.registeredAt,
          },
        ]
      : []
  );

const evolveHand = Hand.definition.evolve;

const withHand = (
  view: Machines,
  name: HandName,
  apply: (hand: HandState) => HandState
): Machines => ({
  ...view,
  hands: replaceOrAppend(view.hands, (line) => line.name === name, {
    name,
    hand: apply(handLineOf(view, name)),
  }),
});

const withPlace = (
  view: Machines,
  threadId: ThreadId,
  workspace: Workspace
): Machines =>
  Option.match(handFolderOf(workspace), {
    onNone: () => view,
    onSome: ({ hand, folder }) => ({
      ...view,
      threads: replaceOrAppend(
        view.threads,
        (line) => line.threadId === threadId,
        {
          working: true,
          leftovers: [],
          deleted: false,
          ...view.threads.find((line) => line.threadId === threadId),
          threadId,
          hand,
          folder,
        }
      ),
    }),
  });

const holdsItsHand = ({ working, leftovers }: HandThreadLine): boolean =>
  working || leftovers.length > 0;

const withThread = (
  view: Machines,
  threadId: ThreadId,
  change: (line: HandThreadLine) => HandThreadLine
): Machines =>
  view.threads.some((line) => line.threadId === threadId)
    ? {
        ...view,
        threads: view.threads
          .map((line) => (line.threadId === threadId ? change(line) : line))
          .filter((line) => !line.deleted || holdsItsHand(line)),
      }
    : view;

const at = (envelope: Domain.Aggregate.Envelope, id: HandName) => ({
  ...envelope,
  id,
});

export class MachinesView extends Domain.View(
  "MachinesView",
  {
    from: [Hand, Project, Settings, Thread],
    key: BrainSingletonKey,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: Machines,
    initial: {
      brainName: Option.none(),
      projects: [],
      hands: [],
      threads: [],
    },
    keyOf: {
      Hand: () => BRAIN_KEY,
      Project: () => BRAIN_KEY,
      Settings: () => BRAIN_KEY,
      Thread: () => BRAIN_KEY,
    },
    version: 1,
    evolve: {
      HandRegistered: (view, event, { envelope, source }) =>
        withHand(view, source.id, (hand) =>
          evolveHand.HandRegistered(hand, event, at(envelope, source.id))
        ),
      HandUpdated: (view, event, { envelope, source }) =>
        withHand(view, source.id, (hand) =>
          evolveHand.HandUpdated(hand, event, at(envelope, source.id))
        ),
      HandStatusRecorded: (view, event, { envelope, source }) =>
        withHand(view, source.id, (hand) =>
          evolveHand.HandStatusRecorded(hand, event, at(envelope, source.id))
        ),
      HandFolderSet: (view, event, { envelope, source }) =>
        withHand(view, source.id, (hand) =>
          evolveHand.HandFolderSet(hand, event, at(envelope, source.id))
        ),
      HandFolderCleared: (view, event, { envelope, source }) =>
        withHand(view, source.id, (hand) =>
          evolveHand.HandFolderCleared(hand, event, at(envelope, source.id))
        ),
      HandRemoved: (view, event, { envelope, source }) =>
        withHand(view, source.id, (hand) =>
          evolveHand.HandRemoved(hand, event, at(envelope, source.id))
        ),
      ProjectAdded: (view, { title, root, isScratch }, { source }) =>
        isScratch
          ? view
          : {
              ...view,
              projects: replaceOrAppend(
                view.projects,
                ({ projectId }) => projectId === source.id,
                { projectId: source.id, title, root }
              ),
            },
      ProjectRenamed: (view, { title }, { source }) => ({
        ...view,
        projects: view.projects.map((project) =>
          project.projectId === source.id ? { ...project, title } : project
        ),
      }),
      ProjectRemoved: (view, _, { source }) => ({
        ...view,
        projects: view.projects.filter(
          ({ projectId }) => projectId !== source.id
        ),
      }),
      SettingsUpdated: (view, { settings }) => ({
        ...view,
        brainName: settings.name,
      }),
      LaunchRequested: (view, { workspace }, { source }) =>
        withPlace(view, source.id, workspace),
      ThreadLaunched: (view, { workspace }, { source }) =>
        withPlace(view, source.id, workspace),
      RunStarted: (view, _, { source }) =>
        withThread(view, source.id, (line) => ({ ...line, working: true })),
      RunSettled: (view, event, { source }) =>
        endsTurn(event)
          ? withThread(view, source.id, (line) => ({
              ...line,
              working: false,
              leftovers: Option.exists(event.onHand, ({ leftover }) => leftover)
                ? [...line.leftovers, event.runId]
                : line.leftovers,
            }))
          : view,
      HandRunClosed: (view, { runId }, { source }) =>
        withThread(view, source.id, (line) => ({
          ...line,
          leftovers: line.leftovers.filter((held) => held !== runId),
        })),
      ThreadDeleted: (view, _, { source }) =>
        withThread(view, source.id, (line) => ({ ...line, deleted: true })),
    },
  },
  {
    description:
      "The machines that run work: this brain's host with each folder project's root, every hand with its settings, last check and project folders, those removed included, and the threads placed on one, each with whether it is starting or working there and which of its ended runs that hand has not confirmed.",
  }
) {}

export const MachinesViewLive = MachinesView.toLayer(
  Effect.succeed(() => readBrainWide())
);
