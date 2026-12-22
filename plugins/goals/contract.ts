import type { IdOf, Static } from "@earendil-works/pi-roam/v1";
import {
  arr,
  bool,
  admin,
  editor,
  EpochMs,
  int,
  lit,
  method,
  nul,
  obj,
  oneOf,
  participant,
  Server,
  SessionId,
  str,
  union,
  viewer,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";

import { messages } from "./messages.ts";
import { goalsPlugin } from "./plugin.ts";

export const CRITERIA_MAX = 32;

export const EVIDENCE_MAX = 2000;

export const COMMAND_SECONDS = 600;

export const CriterionId = str({ min: 1, max: 40, pattern: "^[a-z0-9-]+$" });

export const Judge = union([
  obj({ kind: lit("user") }),
  obj({ kind: lit("model"), rubric: str({ min: 1, max: 4000 }) }),
  obj({
    kind: lit("command"),
    argv: arr(str({ min: 1, max: 4000 })),
    seconds: int({ min: 1, max: 3600 }),
  }),
]);

export type Judge = Static<typeof Judge>;

const Stated = {
  id: CriterionId,
  text: str({ min: 1, max: 1000 }),
  judge: Judge,
};

export const Proposal = obj({
  objective: str({ min: 1, max: 1000 }),
  criteria: arr(obj(Stated)),
});

export type Proposal = Static<typeof Proposal>;

export const Verdict = obj({
  met: bool(),
  evidence: str({ max: EVIDENCE_MAX }),
});

export type Verdict = Static<typeof Verdict>;

export const Criterion = obj({
  ...Stated,
  verdict: union([
    obj({ met: bool(), evidence: str({ max: EVIDENCE_MAX }), at: EpochMs }),
    nul(),
  ]),
});

export type Criterion = Static<typeof Criterion>;

export const Goal = obj({
  id: str({ min: 1, max: 200 }),
  objective: str({ min: 1, max: 1000 }),
  criteria: arr(Criterion),
  paused: bool(),
  since: EpochMs,
});

export type Goal = Static<typeof Goal>;

export const SessionGoal = goalsPlugin.remote("session-goal", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  state: { goal: union([Goal, nul()]) },
  methods: {
    begin: method(obj({ id: str({ min: 1, max: 200 }), proposal: Proposal })),
    judge: method(
      obj({
        goal: str({ min: 1, max: 200 }),
        criterion: CriterionId,
        verdict: Verdict,
      })
    ),
    mark: method(
      obj({
        goal: str({ min: 1, max: 200 }),
        criterion: CriterionId,
        met: bool(),
      })
    ),
    setPaused: method(obj({ paused: bool() })),
    clear: method(obj({})),
  },
  ticks: {
    send: { gives: ["mark", "setPaused", "clear"] },
    work: { gives: ["begin", "judge"] },
  },
});

export const GoalsKind = goalsPlugin.thing("tools", {
  version: 1,
  make: { atLeast: editor, for: "people" },
  override: true,
  placeAtLeast: { people: editor, agents: admin },
  state: { judge: union([ModelChoice, nul()]) },
  methods: { setJudge: method(obj({ judge: union([ModelChoice, nul()]) })) },
  ticks: {
    read: {
      label: messages.message("tickRead"),
      gives: ["judge"],
      atLeast: viewer,
    },
    use: {
      label: messages.message("tickUse"),
      for: "agents",
      gives: ["read"],
      atLeast: participant,
    },
    edit: {
      label: messages.message("tickEdit"),
      for: "people",
      gives: ["read", "setJudge"],
      atLeast: editor,
    },
  },
  input: obj({ judge: union([ModelChoice, nul()]) }),
  seed: { name: "Goals", input: { judge: null } },
});

export type GoalsId = IdOf<typeof GoalsKind>;

export const TITLE_CHARS = 300;

export const GoalAccept = goalsPlugin.request("accept", {
  version: 1,
  input: obj({ proposal: Proposal, replaces: bool() }),
  answer: obj({ accept: oneOf("yes") }),
  answeredBy: { atLeast: participant },
  raisedBy: "agents",
  workerRaise: true,
  notice: false,
  title: messages.message("requestTitle"),
  describe: ({ proposal }) => proposal.objective.slice(0, TITLE_CHARS),
  waiting: "Waiting for a person to accept the goal",
});

export type GoalAcceptInput = Static<typeof GoalAccept.input>;

export const isGoalMet = ({ criteria }: Goal): boolean =>
  criteria.every(({ verdict }) => verdict?.met === true);

export const metCount = ({ criteria }: Goal): number =>
  criteria.filter(({ verdict }) => verdict?.met === true).length;
