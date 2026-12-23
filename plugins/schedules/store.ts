import type {
  FacetHost,
  PiRoamPrincipal,
  Static,
} from "@earendil-works/pi-roam/v1";
import {
  and,
  arr,
  bool,
  Caller,
  EpochMs,
  eq,
  evolveTable,
  gt,
  int,
  invalid,
  json,
  lte,
  method,
  nul,
  obj,
  opt,
  or,
  queries,
  query,
  ThingId,
  union,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

import { LastRun, Plan, Prompt, Standing } from "./contract.ts";
import { messages } from "./messages.ts";
import { schedulesPlugin } from "./plugin.ts";
import { firstAfter, isMissed, MISSED_AFTER_MS, nextAfter } from "./timing.ts";

const NONE = 0;

export const Shown = obj({ plan: Plan, standing: Standing });

const Begun = obj({
  session: WorkspaceId,
  conversation: ConversationKey,
  prompt: Prompt,
  maker: Caller,
});

export type Begun = Static<typeof Begun>;

export const Firing = obj({
  schedule: ThingId,
  place: WorkspaceId,
  maker: Caller,
  plan: Plan,
  slot: EpochMs,
  manual: bool(),
  session: union([WorkspaceId, nul()]),
  begun: union([Begun, nul()]),
  isLate: bool(),
});

export type Firing = Static<typeof Firing>;

export const ScheduleStore = schedulesPlugin.local("store", {
  version: 1,
  params: {},
  members: {
    rows: queries(Shown, { one: obj({ schedule: ThingId }) }),
    make: method(
      obj({
        schedule: ThingId,
        place: WorkspaceId,
        maker: Caller,
        plan: Plan,
        now: EpochMs,
      })
    ),
    setPlan: method(
      obj({
        schedule: ThingId,
        place: union([WorkspaceId, nul()]),
        maker: Caller,
        plan: Plan,
        now: EpochMs,
      })
    ),
    setEnabled: method(
      obj({ schedule: ThingId, enabled: bool(), now: EpochMs })
    ),
    runNow: method(obj({ schedule: ThingId, now: EpochMs })),
    remove: method(obj({ schedule: ThingId })),
    take: method(
      obj({
        now: EpochMs,
        underWay: arr(obj({ schedule: ThingId, slot: EpochMs })),
      }),
      arr(Firing)
    ),
    started: method(
      obj({ schedule: ThingId, slot: EpochMs, session: WorkspaceId })
    ),
    claim: method(
      obj({
        schedule: ThingId,
        slot: EpochMs,
        begun: Begun,
      }),
      bool()
    ),
    giveUp: method(
      obj({ schedule: ThingId, slot: EpochMs, tried: EpochMs, last: LastRun })
    ),
    record: method(obj({ schedule: ThingId, slot: EpochMs, last: LastRun })),
  },
});

const SchedulesFirst = schedulesPlugin.table("schedules", {
  version: 1,
  columns: {
    schedule: ThingId,
    place: WorkspaceId,
    maker: json(Caller, { version: 1 }),
    plan: json(Plan, { version: 1 }),
    enabled: bool(),
    due: EpochMs,
    firing: EpochMs,
    manual: bool(),
    session: json(union([WorkspaceId, nul()]), { version: 1 }),
    last: json(union([LastRun, nul()]), { version: 1 }),
    sent: int(),
  },
  key: ["schedule"],
  indexes: { by_due: ["due"], by_firing: ["firing"] },
});

const Schedules = evolveTable(SchedulesFirst, (table) =>
  table.add("begun", opt(json(Begun, { version: 1 })))
);

const LOST_AFTER_MS = 60 * 60_000;

const isLost = (tried: EpochMs, now: EpochMs): boolean =>
  now - tried > LOST_AFTER_MS;

const NOT_FIRING = {
  firing: NONE as EpochMs,
  session: null,
  begun: undefined,
};

const at = (value: number | undefined): EpochMs => (value ?? NONE) as EpochMs;

export const serveScheduleStore = (host: FacetHost<PiRoamPrincipal>): void => {
  host.serve(ScheduleStore, (_params, self) => {
    const rows = self.table(Schedules);

    return {
      rows: self.queries(
        rows,
        {
          map: ({ plan, enabled, due, last, sent }) => ({
            plan,
            standing: { enabled, due: due === NONE ? null : due, last, sent },
          }),
          reads: ["plan", "enabled", "due", "last", "sent"],
        },
        {
          one: ({ schedule }: { schedule: ThingId }) =>
            query(Schedules).where((row) => eq(row.schedule, schedule)),
        }
      ),
      make: async ({ schedule, place, maker, plan, now }, ctx) =>
        self.tx(async (tx) => {
          tx.put(rows, {
            schedule,
            place,
            maker,
            plan,
            enabled: true,
            due: at(firstAfter(plan.timing, now)),
            firing: at(NONE),
            manual: false,
            session: null,
            last: null,
            sent: 0,
          });

          return null;
        }, ctx),
      setPlan: async ({ schedule, place, maker, plan, now }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { schedule });

          if (row === undefined) {
            return null;
          }

          const kept =
            JSON.stringify(row.plan.timing) === JSON.stringify(plan.timing);

          tx.update(
            rows,
            { schedule },
            {
              plan,
              maker,
              place: place ?? row.place,
              ...(kept || !row.enabled
                ? {}
                : { due: at(firstAfter(plan.timing, now)) }),
            }
          );

          return null;
        }, ctx),
      setEnabled: async ({ schedule, enabled, now }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { schedule });

          if (row !== undefined && row.enabled !== enabled) {
            tx.update(
              rows,
              { schedule },
              {
                enabled,
                ...(enabled || row.manual ? {} : NOT_FIRING),
                due: at(enabled ? firstAfter(row.plan.timing, now) : undefined),
              }
            );
          }

          return null;
        }, ctx),
      runNow: async ({ schedule, now }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { schedule });

          if (row === undefined) {
            return null;
          }

          if (row.firing !== NONE) {
            throw invalid("args", "schedules: already running", {
              message: messages.message("running"),
            });
          }

          tx.update(rows, { schedule }, { firing: now, manual: true });

          return null;
        }, ctx),
      remove: async ({ schedule }, ctx) =>
        self.tx(async (tx) => {
          tx.delete(rows, { schedule });

          return null;
        }, ctx),
      take: async ({ now, underWay }, ctx) =>
        self.tx(async (tx) => {
          const firings: Array<Firing> = [];

          const due = query(Schedules).where((row) =>
            or(
              and(gt(row.due, at(NONE)), lte(row.due, now)),
              gt(row.firing, at(NONE))
            )
          );

          for await (const row of tx.rows(rows, due)) {
            const { schedule, place, maker, plan } = row;

            const isUnderWay = underWay.some(
              (each) => each.schedule === schedule && each.slot === row.firing
            );

            if (isUnderWay) {
              continue;
            }

            const isStale =
              row.firing !== NONE &&
              (row.manual
                ? now - row.firing > MISSED_AFTER_MS
                : isMissed(plan.timing, row.firing, now));

            if (isStale && row.begun === undefined) {
              tx.update(
                rows,
                { schedule },
                {
                  ...NOT_FIRING,
                  last: { at: row.firing, how: "missed", why: "" },
                }
              );
            } else if (row.firing !== NONE) {
              firings.push({
                schedule,
                place,
                maker,
                plan,
                slot: row.firing,
                manual: row.manual,
                session: row.session,
                begun: row.begun ?? null,
                isLate: isStale,
              });
            } else if (isMissed(plan.timing, row.due, now)) {
              tx.update(
                rows,
                { schedule },
                {
                  due: at(nextAfter(plan.timing, row.due, now)),
                  last: { at: row.due, how: "missed", why: "" },
                }
              );
            } else {
              tx.update(
                rows,
                { schedule },
                {
                  due: at(nextAfter(plan.timing, row.due, now)),
                  firing: row.due,
                  manual: false,
                }
              );

              firings.push({
                schedule,
                place,
                maker,
                plan,
                slot: row.due,
                manual: false,
                session: null,
                begun: null,
                isLate: false,
              });
            }
          }

          return firings;
        }, ctx),
      started: async ({ schedule, slot, session }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { schedule });

          if (row !== undefined && row.firing === slot) {
            tx.update(rows, { schedule }, { session });
          }

          return null;
        }, ctx),
      claim: async ({ schedule, slot, begun }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { schedule });
          const stands = row?.firing === slot;

          if (stands) {
            tx.update(rows, { schedule }, { begun });
          }

          return stands;
        }, ctx),
      giveUp: async ({ schedule, slot, tried, last }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { schedule });
          const isKept = row?.begun !== undefined && !isLost(tried, last.at);

          if (row?.firing === slot && !isKept) {
            const why =
              row.begun === undefined ? "" : "It may have been sent. ";

            tx.update(
              rows,
              { schedule },
              {
                ...NOT_FIRING,
                last: { ...last, why: `${why}${last.why}`.slice(0, 500) },
              }
            );
          }

          return null;
        }, ctx),
      record: async ({ schedule, slot, last }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { schedule });

          const isCurrent = row?.firing === slot;

          if (row !== undefined && (isCurrent || last.how === "sent")) {
            tx.update(
              rows,
              { schedule },
              {
                ...(isCurrent ? NOT_FIRING : {}),
                last,
                sent: row.sent + (last.how === "sent" ? 1 : 0),
              }
            );
          }

          return null;
        }, ctx),
    };
  });
};
