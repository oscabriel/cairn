import type {
  SettlementOutcome,
  SubagentStatus,
  SubagentTally,
} from "@cairn/protocol/Subagents";
import { NO_SUBAGENTS, SubagentRecord } from "@cairn/protocol/Subagents";
import { Option, Schema, Struct } from "effect";

export interface TallyChild {
  readonly status: SubagentStatus;
  readonly latest: Option.Option<SettlementOutcome>;
  readonly undelivered: boolean;
}

export const tallyOf = (children: Iterable<TallyChild>): SubagentTally => {
  let working = 0;
  let asking = 0;
  let settled = 0;
  let failed = 0;

  for (const child of children) {
    if (child.status === "working" || child.undelivered) {
      working += 1;
    } else if (child.status === "waiting") {
      asking += 1;
    } else if (Option.contains(child.latest, "failed")) {
      failed += 1;
    } else {
      settled += 1;
    }
  }

  return { working, asking, settled, failed };
};

export const hasLiveChildren = (tally: SubagentTally): boolean =>
  tally.working + tally.asking > 0;

const TallyItem = SubagentRecord.mapFields(
  Struct.pick(["status", "settlements", "delivered"])
);

const decodeItem = Schema.decodeUnknownOption(TallyItem);

const decodeRegistry = Schema.decodeUnknownOption(
  Schema.Struct({ items: Schema.Record(Schema.String, Schema.Json) })
);

export const tallyOfRegistry = (
  registry: Schema.Json | undefined
): SubagentTally =>
  Option.match(decodeRegistry(registry), {
    onNone: () => NO_SUBAGENTS,
    onSome: ({ items }) =>
      tallyOf(
        Object.values(items).flatMap((item) =>
          Option.toArray(
            Option.map(decodeItem(item), (found) => ({
              status: found.status,
              latest: Option.map(
                Option.fromUndefinedOr(found.settlements.at(-1)),
                (last) => last.outcome
              ),
              undelivered: found.delivered < found.settlements.length,
            }))
          )
        )
      ),
  });
