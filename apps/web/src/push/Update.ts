// The push toggle's update. The device is checked once per load; with the permission granted, the
// subscription is re-registered with the server once per load (iOS drops them silently); the
// switch turns push on (asking for the permission from the tap) or off; the badge follows the
// root's count; a tapped notification asks the root to open its path. Each step is a pure function
// of the Model and the root's context (the push component's props).

import { Option } from "effect";
import type { Command } from "effect/ui";
import { UiStruct } from "effect/ui";

import { CheckDevice, DisablePush, EnablePush, ShowBadge } from "./Command.ts";
import type { PushCommands } from "./Command.ts";
import { Events, Message } from "./Message.ts";
import { initial, PushStatus } from "./Model.ts";
import type { Model, PushContext } from "./Model.ts";

/** A step of the push toggle: the next Model, the Commands to run and the events for the root. */
export interface UpdateReturn {
  readonly model: Model;
  readonly commands: ReadonlyArray<Command.Command<Message, PushCommands>>;
  readonly events: ReadonlyArray<Events>;
}

const stay = (model: Model): UpdateReturn => ({
  model,
  commands: [],
  events: [],
});

const running = (
  model: Model,
  ...commands: ReadonlyArray<Command.Command<Message, PushCommands>>
): UpdateReturn => ({ model, commands, events: [] });

/** The toggle at page load: it checks the device and registers the service worker. */
export const init = (): UpdateReturn => running(initial, CheckDevice.make());

/** True when this browser has push and the user allowed notifications. */
export const canPush = (model: Model): boolean =>
  Option.contains(model.support, "supported") && model.permission === "granted";

/** Writes the context's badge when it differs from the last one written, once the device is known. */
const syncBadge = (model: Model, context: PushContext): UpdateReturn =>
  Option.isNone(model.support) || context.badge === model.shownBadge
    ? stay(model)
    : running(
        UiStruct.evolve(model, { shownBadge: context.badge }),
        ShowBadge.make({ count: context.badge })
      );

/**
 * Takes the root's context; a badge count other than the one this load last wrote goes to the app
 * icon once the device was checked, so the first one clears a badge the service worker left (T37).
 */
export const inform = (model: Model, context: PushContext): UpdateReturn =>
  syncBadge(model, context);

/** The toggle's update, over the root's current context. */
export const update = (
  model: Model,
  context: PushContext,
  message: Message
): UpdateReturn =>
  Message.match(message, {
    CheckedDevice: ({ deviceId, permission, support, wanted }) => {
      const pushable =
        support === "supported" && permission === "granted" && wanted;

      return syncBadge(
        UiStruct.evolve(model, {
          support: Option.some(support),
          permission,
          deviceId: Option.some(deviceId),
          // Without push, the permission or the user's wish there is nothing to re-check.
          synced: !pushable,
          status: (status) => (pushable ? status : PushStatus.Off()),
        }),
        context
      );
    },

    SyncedSubscription: ({ subscribed }) =>
      stay(
        UiStruct.evolve(model, {
          synced: true,
          status: subscribed ? PushStatus.On() : PushStatus.Off(),
        })
      ),

    ToggledNotifications: ({ isChecked }) => {
      if (!isChecked) {
        return running(
          UiStruct.evolve(model, { status: PushStatus.Working() }),
          DisablePush.make()
        );
      }

      return Option.match(context.vapidKey, {
        onNone: () =>
          stay(
            UiStruct.evolve(model, {
              status: PushStatus.Failed({
                message:
                  "Cairn is still connecting, so it has no push key yet. Try again in a moment.",
              }),
            })
          ),
        onSome: (vapidKey) =>
          running(
            UiStruct.evolve(model, { status: PushStatus.Working() }),
            EnablePush.make({ vapidKey })
          ),
      });
    },

    SucceededEnable: () =>
      stay(
        UiStruct.evolve(model, {
          permission: "granted",
          synced: true,
          status: PushStatus.On(),
        })
      ),

    SucceededDisable: () =>
      stay(UiStruct.evolve(model, { status: PushStatus.Off() })),

    FailedPush: ({ message: text, permission }) =>
      stay(
        UiStruct.evolve(model, {
          permission,
          synced: true,
          status: PushStatus.Failed({ message: text }),
        })
      ),

    ReportedPresence: () => stay(model),

    ShowedBadge: ({ count }) =>
      stay(UiStruct.evolve(model, { shownBadge: count })),

    ChangedBadge: () => syncBadge(model, context),

    ReceivedOpenRequest: ({ path }) => ({
      model,
      commands: [],
      events: [Events.RequestedNavigate({ path })],
    }),
  });
