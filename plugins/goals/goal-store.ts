import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import {
  bool,
  EpochMs,
  eq,
  invalid,
  json,
  method,
  obj,
  oneOf,
  queries,
  query,
  SessionId,
  str,
} from "@earendil-works/pi-roam/v1";

import { CriterionId, Goal, Proposal, Verdict } from "./contract.ts";
import { goalsPlugin } from "./plugin.ts";

export const GoalStore = goalsPlugin.local("store", {
  version: 1,
  params: {},
  members: {
    rows: queries(Goal, { ofSession: obj({ session: SessionId }) }),
    begin: method(
      obj({
        session: SessionId,
        id: str(),
        proposal: Proposal,
        now: EpochMs,
      })
    ),
    judge: method(
      obj({
        session: SessionId,
        goal: str(),
        criterion: CriterionId,
        verdict: Verdict,
        by: oneOf("user", "judge"),
        now: EpochMs,
      })
    ),
    setPaused: method(obj({ session: SessionId, paused: bool() })),
    clear: method(obj({ session: SessionId })),
  },
});

const Goals = goalsPlugin.table("goals", {
  version: 1,
  columns: { session: SessionId, goal: json(Goal, { version: 1 }) },
  key: ["session"],
});

export const serveGoalStore = (host: FacetHost<PiRoamPrincipal>): void => {
  host.serve(GoalStore, (_params, self) => {
    const rows = self.table(Goals);

    return {
      rows: self.queries(
        rows,
        { map: ({ goal }) => goal, reads: ["goal"] },
        {
          ofSession: ({ session }: { session: SessionId }) =>
            query(Goals).where((row) => eq(row.session, session)),
        }
      ),
      begin: async ({ session, id, proposal, now }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { session });

          if (row?.goal.id === id) {
            return null;
          }

          tx.put(rows, {
            session,
            goal: {
              id,
              objective: proposal.objective,
              criteria: proposal.criteria.map((criterion) => ({
                ...criterion,
                verdict: null,
              })),
              paused: false,
              since: now,
            },
          });

          return null;
        }, ctx),
      judge: async ({ session, goal: id, criterion, verdict, by, now }, ctx) =>
        self.tx(async (tx) => {
          const goal = (await tx.get(rows, { session }))?.goal;
          const found = goal?.criteria.find((each) => each.id === criterion);

          if (goal === undefined || goal.id !== id || found === undefined) {
            throw invalid("args", "goals: that goal is no longer this one");
          }

          if (goal.paused && by === "judge") {
            throw invalid("args", "goals: the person paused this goal");
          }

          if ((found.judge.kind === "user") !== (by === "user")) {
            throw invalid("args", "goals: someone else decides that");
          }

          tx.put(rows, {
            session,
            goal: {
              ...goal,
              criteria: goal.criteria.map((each) =>
                each.id === criterion
                  ? { ...each, verdict: { ...verdict, at: now } }
                  : each
              ),
            },
          });

          return null;
        }, ctx),
      setPaused: async ({ session, paused }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, { session });

          if (row !== undefined) {
            tx.put(rows, { session, goal: { ...row.goal, paused } });
          }

          return null;
        }, ctx),
      clear: async ({ session }, ctx) =>
        self.tx(async (tx) => {
          tx.delete(rows, { session });

          return null;
        }, ctx),
    };
  });
};
