import type { Static } from "@earendil-works/pi-roam/v1";
import {
  admin,
  editor,
  int,
  method,
  nul,
  num,
  obj,
  oneOf,
  Server,
  SessionId,
  ThingId,
  union,
  viewer,
} from "@earendil-works/pi-roam/v1";

import { messages } from "./messages.ts";
import { budgetsPlugin } from "./plugin.ts";

const DOLLARS_MAX = 1_000_000;

const Limit = {
  dollars: union([num({ min: 0.01, max: DOLLARS_MAX }), nul()]),
  tokens: union([int({ min: 1 }), nul()]),
};

export const LimitsSchema = obj(Limit);

export const SpentSchema = obj({
  dollars: num({ min: 0 }),
  tokens: int({ min: 0 }),
});

export const BudgetKind = budgetsPlugin.thing("budget", {
  version: 1,
  make: { atLeast: editor, for: "people" },
  override: true,
  placeAtLeast: { people: editor, agents: admin },
  state: { limits: LimitsSchema },
  methods: { setLimits: method(LimitsSchema) },
  ticks: {
    read: {
      label: messages.message("tickRead"),
      gives: ["limits"],
      atLeast: viewer,
    },
    edit: {
      label: messages.message("tickEdit"),
      for: "people",
      gives: ["read", "setLimits"],
      atLeast: editor,
    },
  },
  input: LimitsSchema,
});

export const InEffect = budgetsPlugin.remote("in-effect", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  state: { thing: union([ThingId, nul()]) },
});

export const SpendReport = obj({
  spent: SpentSchema,
  standing: union([obj({ budget: LimitsSchema, line: LimitsSchema }), nul()]),
});

export type SpendReport = Static<typeof SpendReport>;

export const SessionSpend = budgetsPlugin.remote("session-spend", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({ as: oneOf("worker", "reader") }),
  state: { spend: union([SpendReport, nul()]) },
  methods: { report: method(SpendReport) },
});

export const BudgetRaise = budgetsPlugin.request("raise", {
  version: 1,
  input: obj({
    spent: SpentSchema,
    line: LimitsSchema,
    proposed: LimitsSchema,
  }),
  answer: obj({ raise: oneOf("yes") }),
  answeredBy: { atLeast: editor },
  raisedBy: "agents",
  workerRaise: true,
  notice: false,
  title: messages.message("requestTitle"),
  describe: ({ spent }) =>
    `Spent $${spent.dollars.toFixed(2)} and ${spent.tokens} tokens`,
  waiting: "Waiting for a person to raise the budget",
});

export type BudgetRaiseInput = Static<typeof BudgetRaise.input>;
