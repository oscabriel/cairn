import type { Static } from "@earendil-works/pi-roam/v1";
import {
  callerKeyOf,
  defineFacet,
  epochNow,
  invalid,
} from "@earendil-works/pi-roam/v1";
import {
  callerOf,
  Things,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";

import type { Plan, Standing } from "./contract.ts";
import { ScheduleKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { serveRunner } from "./runner.ts";
import { ScheduleStore, serveScheduleStore } from "./store.ts";
import { firstAfter } from "./timing.ts";
import { isTimeZone } from "./zoned-time.ts";

type PlanNow = Static<typeof Plan>;

const NO_PLAN: PlanNow = {
  prompt: "Nothing",
  timing: { kind: "every", minutes: 60 },
};

const OFF: Static<typeof Standing> = {
  enabled: false,
  due: null,
  last: null,
  sent: 0,
};

const check = ({ timing }: PlanNow): void => {
  if (timing.kind === "daily" && timing.days.length === 0) {
    throw invalid("args", "schedules: no days", {
      message: messages.message("noDays"),
    });
  }

  if (timing.kind === "daily" && !isTimeZone(timing.timeZone)) {
    throw invalid("args", "schedules: no such time zone", {
      message: messages.message("noZone"),
    });
  }

  if (timing.kind === "once" && firstAfter(timing, epochNow()) === undefined) {
    throw invalid("args", "schedules: in the past", {
      message: messages.message("past"),
    });
  }
};

export default defineFacet((host) => {
  serveScheduleStore(host);
  serveRunner(host);

  thingServer(host, ScheduleKind, {
    implement: ({
      thing: schedule,
      workspace: place,
      caller,
      self: object,
    }) => {
      const store = object.get(ScheduleStore, {});

      const found = object.liveQuery(
        store.rows.one,
        { schedule },
        { first: 1 }
      );

      return {
        plan: () =>
          object.derive([found], ([{ rows }]) => rows[0]?.plan ?? NO_PLAN),
        standing: () =>
          object.derive([found], ([{ rows }]) => rows[0]?.standing ?? OFF),
        setPlan: async (plan, ctx) => {
          check(plan);

          const answer = await (
            await ctx.get(Things, {})
          ).answerOf(
            {
              workspace: place,
              thing: schedule,
              callerKey: callerKeyOf(caller),
            },
            ctx
          );

          return await store.setPlan(
            {
              schedule,
              place: answer?.depth === 0 ? place : null,
              maker: caller,
              plan,
              now: epochNow(),
            },
            ctx
          );
        },
        setEnabled: async ({ enabled }, ctx) =>
          store.setEnabled({ schedule, enabled, now: epochNow() }, ctx),
        runNow: async (_args, ctx) =>
          store.runNow({ schedule, now: epochNow() }, ctx),
      };
    },
    making: async ({ thing: schedule, workspace: place, input, by }, ctx) => {
      check(input);

      await (
        await ctx.get(ScheduleStore, {})
      ).make(
        {
          schedule,
          place,
          maker: callerOf(by),
          plan: input,
          now: epochNow(),
        },
        ctx
      );
    },
    deleted: async (schedule, ctx) => {
      await (await ctx.get(ScheduleStore, {})).remove({ schedule }, ctx);
    },
  });
});
