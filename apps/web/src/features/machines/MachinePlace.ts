import { shownHandTitle } from "@cairn/domain/HandStatus";
import type { ThreadId } from "@cairn/domain/Ids";
import { HandName, handFolderOf } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import { handLabelOf } from "@cairn/domain/views/MachinesView";
import type { HandLabel, Machines } from "@cairn/domain/views/MachinesView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { Status } from "../../kit/Badge.ts";

export const MachinePlace = Schema.Struct({
  name: HandName,
  title: Schema.String,
  host: Schema.Option(Schema.String),
  folder: Schema.Option(Schema.String),
  standing: Schema.Literals(["registered", "removed", "unknown", "unread"]),
});

export type MachinePlace = typeof MachinePlace.Type;

export type MachinesResult = AsyncResult.AsyncResult<
  { readonly state: Option.Option<Machines> },
  unknown
>;

export const machinesOf = (result: MachinesResult): Option.Option<Machines> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const hostOf = (
  machines: Option.Option<Machines>,
  name: HandName
): Option.Option<string> =>
  Option.flatMap(machines, ({ hands }) =>
    Option.flatMap(
      Option.fromUndefinedOr(hands.find((line) => line.name === name)),
      ({ hand }) =>
        hand._tag === "Registered" ? Option.some(hand.host) : Option.none()
    )
  );

export const shownMachineTitle = (name: string, title: string): string => {
  const shown = shownHandTitle(title);

  return shown === "" ? name : shown;
};

export const machineTitleOr = (
  name: string,
  title: Option.Option<string>
): string =>
  Option.match(title, {
    onNone: () => name,
    onSome: (known) => shownMachineTitle(name, known),
  });

const placeOf = (
  machines: Option.Option<Machines>,
  name: HandName,
  folder: Option.Option<string>
): MachinePlace => {
  const label = Option.map(machines, (shown): HandLabel =>
    handLabelOf(shown, name)
  );

  return {
    name,
    title: shownMachineTitle(
      name,
      Option.getOrElse(
        Option.flatMap(label, ({ title }) => title),
        (): string => name
      )
    ),
    host: hostOf(machines, name),
    folder,
    standing: Option.match(label, {
      onNone: () => "unread" as const,
      onSome: ({ standing }) => standing,
    }),
  };
};

export const placeOfHandFolder = (
  machines: Option.Option<Machines>,
  { hand, folder }: { readonly hand: HandName; readonly folder: string }
): MachinePlace => placeOf(machines, hand, Option.some(folder));

export const placeOfWorkspace = (
  machines: Option.Option<Machines>,
  workspace: Workspace
): Option.Option<MachinePlace> =>
  Option.map(handFolderOf(workspace), (held) =>
    placeOfHandFolder(machines, held)
  );

export const placeOfHandName = (
  machines: Option.Option<Machines>,
  name: HandName
): MachinePlace => placeOf(machines, name, Option.none());

export const placesOfThreads = (
  machines: Option.Option<Machines>
): ReadonlyMap<ThreadId, MachinePlace> =>
  new Map(
    Option.match(machines, {
      onNone: () => [],
      onSome: ({ threads }) =>
        threads.map(
          ({ threadId, hand, folder }) =>
            [
              threadId,
              placeOf(machines, hand, Option.fromUndefinedOr(folder)),
            ] as const
        ),
    })
  );

export const onPlace = ({ title }: MachinePlace): string => `On ${title}`;

export const STANDING_TEXT: Readonly<
  Record<MachinePlace["standing"], Option.Option<string>>
> = {
  registered: Option.none(),
  unread: Option.none(),
  removed: Option.some("Removed from Cairn"),
  unknown: Option.some("Not registered with this brain"),
};

export const placeText = (place: MachinePlace): string =>
  [
    onPlace(place),
    ...Option.toArray(place.folder),
    ...Option.toArray(STANDING_TEXT[place.standing]),
  ].join(" · ");

export const withFolder = (
  place: MachinePlace,
  folder: string | undefined
): MachinePlace => ({
  ...place,
  folder: Option.orElse(place.folder, () => Option.fromUndefinedOr(folder)),
});

export const placeStanding = (place: MachinePlace): Option.Option<Status> => {
  if (place.standing === "removed") {
    return Option.some({ tone: "neutral", mark: "idle", word: "Removed" });
  }

  return place.standing === "unknown"
    ? Option.some({ tone: "waiting", mark: "warning", word: "Not registered" })
    : Option.none();
};

const FOLDER_TAIL = 2;

export const folderTail = (folder: string): string => {
  const parts = folder.split("/").filter((part) => part !== "");

  return parts.length <= FOLDER_TAIL
    ? folder
    : `…/${parts.slice(-FOLDER_TAIL).join("/")}`;
};

export const ADD_IT_AGAIN_TEXT =
  "To go on here, add it again under the same name in Settings, under Machines.";

export const isGone = ({ standing }: MachinePlace): boolean =>
  standing === "removed" || standing === "unknown";

export const heldForGood = (place: MachinePlace): string =>
  place.standing === "removed"
    ? `${place.title} was removed from Cairn, so nothing can be sent to this thread. ${ADD_IT_AGAIN_TEXT}`
    : `${place.title} is not registered with this brain, so nothing can be sent to this thread. ${ADD_IT_AGAIN_TEXT}`;

export const heldUntilRunEnds = (place: MachinePlace): string =>
  `Runs on ${place.title}; it takes the next message when this run ends.`;

export const stoppingText = (place: MachinePlace): string =>
  `Stopping; waiting for ${place.title} to confirm.`;

export const NOT_ON_A_HAND_YET = "Not on a hand yet";
