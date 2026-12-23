import type { IdOf, Static } from "@earendil-works/pi-roam/v1";
import {
  arr,
  bool,
  editor,
  EpochMs,
  int,
  lit,
  method,
  nul,
  obj,
  oneOf,
  Session,
  SessionId,
  str,
  union,
  viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

import { messages } from "./messages.ts";
import { schedulesPlugin } from "./plugin.ts";

export const PROMPT_MAX = 20_000;

export const TimingSchema = union([
  obj({ kind: lit("every"), minutes: int({ min: 1, max: 527_040 }) }),
  obj({
    kind: lit("daily"),
    time: str({ pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" }),
    days: arr(int({ min: 0, max: 6 })),
    timeZone: str({ min: 1, max: 100 }),
  }),
  obj({ kind: lit("once"), at: EpochMs }),
]);

export const Prompt = str({ min: 1, max: PROMPT_MAX });

export const LastRun = obj({
  at: EpochMs,
  how: oneOf("sent", "skipped", "missed", "failed"),
  why: str({ max: 500 }),
});

export type LastRun = Static<typeof LastRun>;

export const Plan = obj({ prompt: Prompt, timing: TimingSchema });

export const Standing = obj({
  enabled: bool(),
  due: union([EpochMs, nul()]),
  last: union([LastRun, nul()]),
  sent: int({ min: 0 }),
});

export const ScheduleKind = schedulesPlugin.thing("schedule", {
  version: 1,
  make: { atLeast: editor },
  state: { plan: Plan, standing: Standing },
  methods: {
    setPlan: method(Plan),
    setEnabled: method(obj({ enabled: bool() })),
    runNow: method(obj({})),
  },
  ticks: {
    read: {
      label: messages.message("tickRead"),
      gives: ["plan", "standing"],
      atLeast: viewer,
    },
    edit: {
      label: messages.message("tickEdit"),
      gives: ["read", "setPlan", "setEnabled", "runNow"],
      atLeast: editor,
    },
  },
  input: Plan,
});

const Sent = {
  conversation: ConversationKey,
  requestId: str({ min: 1, max: 200 }),
};

export const SessionDelivery = schedulesPlugin.remote("delivery", {
  version: 1,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: {
    prepare: method(
      obj({}),
      obj({ conversation: ConversationKey, working: bool() })
    ),
    send: method(obj({ ...Sent, text: Prompt, name: str() })),
    wasSent: method(obj(Sent), bool()),
  },
});

export type ScheduleId = IdOf<typeof ScheduleKind>;

export const ScheduleId = str<ScheduleId>();
