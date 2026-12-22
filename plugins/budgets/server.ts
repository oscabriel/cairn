import type {
  PiRoamPrincipal,
  SessionId,
  AdmitSelf,
} from "@earendil-works/pi-roam/v1";
import {
  allow,
  constant,
  defineFacet,
  deny,
  forbidden,
} from "@earendil-works/pi-roam/v1";
import {
  callerKey,
  serveRequestTypes,
  SessionAccess,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";

import {
  BudgetKind,
  BudgetRaise,
  LimitsSchema,
  SessionSpend,
} from "./contract.ts";
import { serveInEffect } from "./in-effect.ts";
import { budgetsPlugin } from "./plugin.ts";
import { serveSpendStore, SpendStore } from "./spend-store.ts";

const LimitsValue = budgetsPlugin.thingValue(BudgetKind, "limits", {
  version: 1,
  schema: LimitsSchema,
  empty: { dollars: null, tokens: null },
});

const admitToSpend = (
  { session }: { readonly session: SessionId },
  principal: PiRoamPrincipal,
  self: AdmitSelf
) => {
  if (principal.kind === "worker") {
    return constant(
      principal.session === session
        ? allow({ as: "worker" as const })
        : deny("budgets: another session's spend")
    );
  }

  const access = self.get(SessionAccess, {
    session,
    callerKey: callerKey(principal),
  }).answer;

  return self.derive([access], ([answer]) =>
    answer?.ticks.includes("read") === true
      ? allow({ as: "reader" as const })
      : deny("budgets: no access to this session")
  );
};

export default defineFacet((host, self) => {
  serveInEffect(host);
  serveRequestTypes(self, [BudgetRaise]);
  serveSpendStore(host);

  self.contribute(SessionRemoved, async (session, ctx) => {
    await (await ctx.get(SpendStore, {})).remove({ session }, ctx);
  });

  host.serve(
    SessionSpend,
    ({ session }, _principal, { as }, object) => {
      const store = object.get(SpendStore, {});

      const found = object.liveQuery(
        store.rows.ofSession,
        { session },
        { first: 1 }
      );

      return {
        spend: object.derive([found], ([{ rows }]) => rows[0] ?? null),
        report: async (report, ctx) => {
          if (as !== "worker") {
            throw forbidden("budgets: only the session itself reports");
          }

          return store.put({ session, report }, ctx);
        },
      };
    },
    { admit: admitToSpend }
  );

  thingServer(host, BudgetKind, {
    values: [LimitsValue],
    implement: ({ thing, self: object }) => {
      const limits = LimitsValue.at(object, thing);

      return {
        limits: () => limits.value,
        setLimits: async (to, ctx) => limits.update(() => to, ctx),
      };
    },
    making: async ({ thing, input }, ctx) => {
      await LimitsValue.start(thing, input, ctx);
    },
  });
});
