import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import {
  HandConfig,
  HandFolderInfo,
  HandHost,
  HandReach,
  HandReport,
  HandStatus,
  HandTitle,
  sameHandConfig,
  UNCHECKED_HAND,
} from "../HandStatus.ts";
import { ProjectId } from "../Ids.ts";
import { HandName, Title } from "../Types.ts";

export const ProjectHandFolder = Schema.Struct({
  projectId: ProjectId,
  ...HandFolderInfo.fields,
  checkedAt: Schema.DateTimeUtc,
});

export type ProjectHandFolder = typeof ProjectHandFolder.Type;

export const RegisteredHand = Schema.TaggedStruct("Registered", {
  title: Title,
  ...HandConfig.fields,
  folders: Schema.Array(ProjectHandFolder),
  status: HandStatus,
  registeredAt: Schema.DateTimeUtc,
});

export type RegisteredHand = typeof RegisteredHand.Type;

export const HandState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  RegisteredHand,
  Schema.TaggedStruct("Removed", {
    title: Title,
    host: HandConfig.fields.host,
    removedAt: Schema.DateTimeUtc,
  }),
]);

export type HandState = typeof HandState.Type;

export class HandRegistered extends Domain.Event("HandRegistered", {
  title: Title,
  config: HandConfig,
}) {}

export class HandUpdated extends Domain.Event("HandUpdated", {
  title: Title,
  config: HandConfig,
}) {}

export class HandStatusRecorded extends Domain.Event("HandStatusRecorded", {
  report: HandReport,
}) {}

export class HandFolderSet extends Domain.Event("HandFolderSet", {
  projectId: ProjectId,
  found: HandFolderInfo,
}) {}

export class HandFolderCleared extends Domain.Event("HandFolderCleared", {
  projectId: ProjectId,
}) {}

export class HandRemoved extends Domain.Event("HandRemoved", {}) {}

export class HandExists extends Domain.Rejection(
  "HandExists",
  { hand: HandName },
  { httpApiStatus: 409 }
) {}

export class HandNameTaken extends Domain.Rejection(
  "HandNameTaken",
  { hand: HandName, host: HandHost },
  { httpApiStatus: 409 }
) {}

export class HandNotFound extends Domain.Rejection(
  "HandNotFound",
  { hand: HandName },
  { httpApiStatus: 404 }
) {}

export class HandAlreadyRemoved extends Domain.Rejection(
  "HandAlreadyRemoved",
  { hand: HandName },
  { httpApiStatus: 409 }
) {}

export class HandUnverified extends Domain.Rejection(
  "HandUnverified",
  { hand: HandName, reach: HandReach },
  { httpApiStatus: 503 }
) {}

export class SeedHand extends Domain.Command("SeedHand", {
  input: { hand: HandName, title: HandTitle, config: HandConfig },
  events: [HandRegistered],
  rejects: [],
}) {}

export class RegisterHand extends Domain.Command("RegisterHand", {
  middleware: [AuthMiddleware],
  input: {
    hand: HandName,
    title: HandTitle,
    config: HandConfig,
    report: HandReport,
  },
  events: [HandRegistered, HandStatusRecorded],
  rejects: [HandExists, HandNameTaken, HandUnverified, Forbidden],
}) {}

export class UpdateHand extends Domain.Command("UpdateHand", {
  middleware: [AuthMiddleware],
  input: {
    hand: HandName,
    title: Schema.OptionFromNullOr(HandTitle),
    config: HandConfig,
    report: Schema.OptionFromNullOr(HandReport),
  },
  events: [HandUpdated, HandStatusRecorded],
  rejects: [HandNotFound, HandAlreadyRemoved, HandUnverified, Forbidden],
}) {}

export class RecordHandStatus extends Domain.Command("RecordHandStatus", {
  input: { hand: HandName, config: HandConfig, report: HandReport },
  events: [HandStatusRecorded],
  rejects: [HandNotFound, HandAlreadyRemoved],
}) {}

export class SetHandFolder extends Domain.Command("SetHandFolder", {
  middleware: [AuthMiddleware],
  input: {
    hand: HandName,
    projectId: ProjectId,
    config: HandConfig,
    found: HandFolderInfo,
  },
  events: [HandFolderSet],
  rejects: [HandNotFound, HandAlreadyRemoved, HandUnverified, Forbidden],
}) {}

export class ClearHandFolder extends Domain.Command("ClearHandFolder", {
  middleware: [AuthMiddleware],
  input: { hand: HandName, projectId: ProjectId },
  events: [HandFolderCleared],
  rejects: [HandNotFound, HandAlreadyRemoved, Forbidden],
}) {}

export class RemoveHand extends Domain.Command("RemoveHand", {
  middleware: [AuthMiddleware],
  input: { hand: HandName },
  events: [HandRemoved],
  rejects: [HandNotFound, HandAlreadyRemoved, Forbidden],
}) {}

export const registeredHand = (
  state: HandState,
  hand: HandName
): RegisteredHand | HandNotFound | HandAlreadyRemoved => {
  if (state._tag === "Absent") {
    return new HandNotFound({ hand });
  }

  return state._tag === "Removed" ? new HandAlreadyRemoved({ hand }) : state;
};

export const handConfigOf = ({
  host,
  runtime,
  agent,
  home,
}: HandConfig): HandConfig => ({ host, runtime, agent, home });

export const handFolderFor = (
  hand: RegisteredHand,
  projectId: ProjectId
): Option.Option<ProjectHandFolder> =>
  Option.fromUndefinedOr(
    hand.folders.find((held) => held.projectId === projectId)
  );

export class Hand extends Domain.Aggregate(
  "Hand",
  {
    id: HandName,
    state: HandState,
    initial: { _tag: "Absent" },
    commands: [
      SeedHand,
      RegisterHand,
      UpdateHand,
      RecordHandStatus,
      SetHandFolder,
      ClearHandFolder,
      RemoveHand,
    ],
    keyOf: (command) => command.hand,
    decide: {
      SeedHand: (hand, { title, config }) =>
        hand._tag === "Absent" ? [new HandRegistered({ title, config })] : [],
      RegisterHand: Effect.fn("Hand.RegisterHand")(function* (
        hand,
        { hand: name, title, config, report }
      ) {
        yield* commandBrainWide();

        if (hand._tag === "Registered") {
          return yield* new HandExists({ hand: name });
        }

        if (hand._tag === "Removed" && hand.host !== config.host) {
          return yield* new HandNameTaken({ hand: name, host: hand.host });
        }

        return report.reach === "reachable"
          ? [
              new HandRegistered({ title, config }),
              new HandStatusRecorded({ report }),
            ]
          : yield* new HandUnverified({ hand: name, reach: report.reach });
      }),
      UpdateHand: Effect.fn("Hand.UpdateHand")(function* (
        hand,
        { hand: name, title: wanted, config, report }
      ) {
        yield* commandBrainWide();

        const registered = registeredHand(hand, name);

        if (registered._tag !== "Registered") {
          return yield* registered;
        }

        const title = Option.getOrElse(wanted, () => registered.title);

        if (sameHandConfig(handConfigOf(registered), config)) {
          return registered.title === title
            ? []
            : [new HandUpdated({ title, config })];
        }

        return Option.isSome(report) && report.value.reach === "reachable"
          ? [
              new HandUpdated({ title, config }),
              new HandStatusRecorded({ report: report.value }),
            ]
          : yield* new HandUnverified({
              hand: name,
              reach: Option.match(report, {
                onNone: () => "unknown" as const,
                onSome: ({ reach }) => reach,
              }),
            });
      }),
      RecordHandStatus: (hand, command) => {
        const registered = registeredHand(hand, command.hand);

        if (registered._tag !== "Registered") {
          return registered;
        }

        return sameHandConfig(handConfigOf(registered), command.config)
          ? [new HandStatusRecorded({ report: command.report })]
          : [];
      },
      SetHandFolder: Effect.fn("Hand.SetHandFolder")(function* (hand, command) {
        yield* commandBrainWide();

        const registered = registeredHand(hand, command.hand);

        if (registered._tag !== "Registered") {
          return yield* registered;
        }

        return sameHandConfig(handConfigOf(registered), command.config)
          ? [
              new HandFolderSet({
                projectId: command.projectId,
                found: command.found,
              }),
            ]
          : yield* new HandUnverified({
              hand: command.hand,
              reach: "unknown",
            });
      }),
      ClearHandFolder: Effect.fn("Hand.ClearHandFolder")(
        function* (hand, command) {
          yield* commandBrainWide();

          const registered = registeredHand(hand, command.hand);

          if (registered._tag !== "Registered") {
            return yield* registered;
          }

          return Option.isSome(handFolderFor(registered, command.projectId))
            ? [new HandFolderCleared({ projectId: command.projectId })]
            : [];
        }
      ),
      RemoveHand: Effect.fn("Hand.RemoveHand")(function* (hand, command) {
        yield* commandBrainWide();

        const registered = registeredHand(hand, command.hand);

        return registered._tag === "Registered"
          ? [new HandRemoved({})]
          : yield* registered;
      }),
    },
    evolve: {
      HandRegistered: (_, { title, config }, { at }) => ({
        _tag: "Registered" as const,
        title,
        ...config,
        folders: [],
        status: UNCHECKED_HAND,
        registeredAt: at,
      }),
      HandUpdated: (hand, { title, config }) =>
        hand._tag === "Registered" ? { ...hand, title, ...config } : hand,
      HandStatusRecorded: (hand, { report }, { at }) =>
        hand._tag === "Registered"
          ? { ...hand, status: { ...report, checkedAt: Option.some(at) } }
          : hand,
      HandFolderSet: (hand, { projectId, found }, { at }) =>
        hand._tag === "Registered"
          ? {
              ...hand,
              folders: [
                ...hand.folders.filter((held) => held.projectId !== projectId),
                { projectId, ...found, checkedAt: at },
              ],
            }
          : hand,
      HandFolderCleared: (hand, { projectId }) =>
        hand._tag === "Registered"
          ? {
              ...hand,
              folders: hand.folders.filter(
                (held) => held.projectId !== projectId
              ),
            }
          : hand,
      HandRemoved: (hand, _, { at }) =>
        hand._tag === "Registered"
          ? {
              _tag: "Removed" as const,
              title: hand.title,
              host: hand.host,
              removedAt: at,
            }
          : hand,
    },
  },
  {
    description:
      "A trusted machine of the user's that runs an agent for this brain over SSH: its title, SSH host, programs, what its last check found, and the folder each project uses there. Its name keeps meaning that machine after it is removed: the name is registered again only with the SSH host it had.",
  }
) {}
