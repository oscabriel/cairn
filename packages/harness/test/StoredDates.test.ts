import { handReadinessOf, UNCHECKED_HAND } from "@cairn/domain/HandStatus";
import { RunId, ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import { openOnHand } from "@cairn/domain/RunOnHand";
import type { EarlierOutcome } from "@cairn/domain/RunOnHand";
import {
  locationsOfDetails,
  sendOfDetails,
  statusOfDetails,
  stopOfDetails,
  SubagentLocationsDetails,
  SubagentSendDetails,
  SubagentStatusDetails,
  SubagentStopDetails,
} from "@cairn/domain/SubagentTools";
import type { SubagentHandSide } from "@cairn/domain/SubagentTools";
import { HandName, HandPath } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Option } from "effect";
import type { Schema } from "effect";

import { decodeNote } from "../src/pi/WakeBatching.ts";
import { toJsonValue } from "../src/tools/SchemaParams.ts";

const AT = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");

const MAC = HandName.make("mac");

const CHILD = ThreadId.make("t-child");

const WAS: EarlierOutcome = {
  outcome: "failed",
  errorClass: Option.some("unknown"),
  errorDetail: Option.none(),
  ending: "unknown",
  recordedAt: Option.some(AT),
};

const SIDE: SubagentHandSide = {
  hand: MAC,
  title: Option.some("My Mac"),
  folder: HandPath.make("/Users/me/work"),
  activity: "working",
  errorClass: Option.none(),
  standing: Option.some({
    ...openOnHand(MAC),
    linkLost: Option.some({ since: AT, detail: "gone", asked: true }),
    correction: Option.some({ at: AT, was: WAS }),
  }),
  model: "gpt-6-codex",
};

const ABOUT = { childThreadId: CHILD, title: Option.none() };

const stored = <A>(schema: Schema.Codec<A, unknown>, value: A): unknown =>
  structuredClone(toJsonValue(schema)(value));

describe("details and notes that hold a date, read back from JSON", () => {
  it("reads what subagent_locations kept", () => {
    const status = { ...UNCHECKED_HAND, checkedAt: Option.some(AT) };
    const details: SubagentLocationsDetails = {
      here: { name: Option.none(), root: Option.none() },
      hands: [
        {
          name: MAC,
          title: "My Mac",
          folder: Option.none(),
          status,
          readiness: handReadinessOf(status),
        },
      ],
    };

    expect(
      locationsOfDetails(stored(SubagentLocationsDetails, details))
    ).toStrictEqual(Option.some(details));
  });

  it("reads what subagent_send, subagent_stop and subagent_status kept", () => {
    const sent: SubagentSendDetails = {
      ...ABOUT,
      delivery: "started",
      model: Option.none(),
      freshContext: false,
      onHand: Option.some(SIDE),
    };
    const stopped: SubagentStopDetails = {
      ...ABOUT,
      alreadyStopped: false,
      alreadyAsked: false,
      hand: Option.some(MAC),
      onHand: Option.some(SIDE),
    };
    const seen: SubagentStatusDetails = {
      childThreadId: Option.none(),
      count: 1,
      activeCount: 1,
      children: [{ ...ABOUT, onHand: Option.some(SIDE) }],
    };

    expect(sendOfDetails(stored(SubagentSendDetails, sent))).toStrictEqual(
      Option.some(sent)
    );
    expect(stopOfDetails(stored(SubagentStopDetails, stopped))).toStrictEqual(
      Option.some(stopped)
    );
    expect(statusOfDetails(stored(SubagentStatusDetails, seen))).toStrictEqual(
      Option.some(seen)
    );
  });

  it("reads a subagent_status result kept before it named the children", () => {
    expect(
      statusOfDetails({ childThreadId: null, count: 2, activeCount: 1 })
    ).toStrictEqual(
      Option.some({
        childThreadId: Option.none(),
        count: 2,
        activeCount: 1,
        children: [],
      })
    );
  });

  it("reads a subagent_stop result kept before it said a stop was already asked", () => {
    const { alreadyAsked, ...kept } = {
      ...ABOUT,
      title: "Build it",
      alreadyStopped: false,
      alreadyAsked: false,
      hand: null,
      onHand: null,
    };

    expect(
      Option.map(stopOfDetails(kept), (details) => details.alreadyAsked)
    ).toStrictEqual(Option.some(alreadyAsked));
  });

  it("reads a correction note, so it still joins a wake", () => {
    const note: HarnessNote = {
      _tag: "Settlement",
      childThreadId: CHILD,
      runId: RunId.make("hand-run-1"),
      outcome: "completed",
      errorClass: Option.none(),
      check: Option.none(),
      title: Option.none(),
      workspace: Option.none(),
      handTitle: "My Mac",
      summary: Option.none(),
      result: Option.none(),
      resultMissing: false,
      changes: Option.none(),
      errorDetail: Option.none(),
      wakesPaused: false,
      parentStop: Option.none(),
      handEnding: Option.some("confirmed"),
      corrects: Option.some(WAS),
    };

    expect(decodeNote(stored(HarnessNote, note))).toStrictEqual(
      Option.some(note)
    );
  });
});
