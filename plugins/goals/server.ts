import type {
  AdmitSelf,
  PiRoamPrincipal,
  SessionId,
} from "@earendil-works/pi-roam/v1";
import {
  allow,
  constant,
  defineFacet,
  deny,
  epochNow,
  nul,
  union,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
  callerKey,
  serveRequestTypes,
  SessionAccess,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";

import { GoalAccept, GoalsKind, SessionGoal } from "./contract.ts";
import { GoalStore, serveGoalStore } from "./goal-store.ts";
import { goalsPlugin } from "./plugin.ts";

const JudgeValue = goalsPlugin.thingValue(GoalsKind, "judge", {
  version: 1,
  schema: union([ModelChoice, nul()]),
  empty: null,
});

const admitToGoal = (
  { session }: { readonly session: SessionId },
  principal: PiRoamPrincipal,
  self: AdmitSelf
) => {
  if (principal.kind === "worker") {
    return constant(
      principal.session === session
        ? allow({ granted: ["work" as const] })
        : deny("goals: another session's goal")
    );
  }

  const access = self.get(SessionAccess, {
    session,
    callerKey: callerKey(principal),
  }).answer;

  return self.derive([access], ([answer]) => {
    if (answer?.ticks.includes("read") !== true) {
      return deny("goals: no access to this session");
    }

    return allow({
      granted: answer.ticks.includes("send") ? ["send" as const] : [],
    });
  });
};

export default defineFacet((host, self) => {
  serveRequestTypes(self, [GoalAccept]);
  serveGoalStore(host);

  self.contribute(SessionRemoved, async (session, ctx) => {
    await (await ctx.get(GoalStore, {})).clear({ session }, ctx);
  });

  host.serve(
    SessionGoal,
    ({ session }, _principal, _admitted, object) => {
      const store = object.get(GoalStore, {});

      const found = object.liveQuery(
        store.rows.ofSession,
        { session },
        { first: 1 }
      );

      return {
        goal: object.derive([found], ([{ rows }]) => rows[0] ?? null),
        begin: async ({ id, proposal }, ctx) =>
          await store.begin({ session, id, proposal, now: epochNow() }, ctx),
        judge: async (verdict, ctx) =>
          await store.judge(
            { session, ...verdict, by: "judge", now: epochNow() },
            ctx
          ),
        mark: async ({ goal, criterion, met }, ctx) =>
          await store.judge(
            {
              session,
              goal,
              criterion,
              verdict: { met, evidence: "" },
              by: "user",
              now: epochNow(),
            },
            ctx
          ),
        setPaused: async ({ paused }, ctx) =>
          await store.setPaused({ session, paused }, ctx),
        clear: async (_args, ctx) => await store.clear({ session }, ctx),
      };
    },
    { admit: admitToGoal }
  );

  thingServer(host, GoalsKind, {
    values: [JudgeValue],
    implement: ({ thing, self: object }) => {
      const judge = JudgeValue.at(object, thing);

      return {
        judge: () => judge.value,
        setJudge: async ({ judge: to }, ctx) => judge.update(() => to, ctx),
      };
    },
    making: async ({ thing, input }, ctx) => {
      await JudgeValue.start(thing, input.judge, ctx);
    },
  });
});
