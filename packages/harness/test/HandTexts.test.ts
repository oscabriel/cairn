import { HandUnavailable, HandUncertain } from "@cairn/domain/HandStatus";
import type { HandReadiness } from "@cairn/domain/HandStatus";
import { ThreadId } from "@cairn/domain/Ids";
import { openOnHand } from "@cairn/domain/RunOnHand";
import type { RunOnHand } from "@cairn/domain/RunOnHand";
import { HandName, HandPath } from "@cairn/domain/Types";
import type { RunActivity, RunFailureClass } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import { STAY_TEXT } from "../src/hands/HandTexts.ts";
import {
  HandFolderProblem,
  HandRefusal,
  HandSendRefusal,
  handSpawnRefusedText,
  listText,
  onHandText,
  sendText,
  stopText,
  SubagentHandFolderBad,
  SubagentHandFolderBusy,
  SubagentHandFolderUnset,
  SubagentHandNotReady,
  SubagentHandRefused,
  SubagentHandUnknown,
  SubagentOnHand,
} from "../src/tools/SubagentTools.ts";
import type {
  HandSpawnRefused,
  SubagentSummary,
} from "../src/tools/SubagentTools.ts";

const MAC = HandName.make("mac");

const CHILD = ThreadId.make("t-child");

const FOLDER = HandPath.make("/Users/me/work");

const SINCE = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");

interface Said {
  readonly activity: RunActivity;
  readonly errorClass?: RunFailureClass;
  readonly run?: Partial<RunOnHand>;
  readonly model?: string;
}

const sideOf = ({ activity, errorClass, run, model }: Said) =>
  Option.some({
    hand: MAC,
    title: Option.some("My Mac"),
    folder: FOLDER,
    activity,
    errorClass: Option.fromUndefinedOr(errorClass),
    standing: Option.some({ ...openOnHand(MAC), ...run }),
    ...(model === undefined ? {} : { model }),
  });

const statusOf = (said: Said): string => {
  const summary: SubagentSummary = {
    threadId: CHILD,
    title: Option.some("Build it"),
    activity: said.activity,
    stopRequested: said.run?.stop === "requested",
    archived: false,
    model: Option.none(),
    workspace: { _tag: "HandFolder", hand: MAC, folder: FOLDER },
    questions: [],
    approvalsWithUser: 0,
    onHand: sideOf(said),
  };

  return listText([summary]);
};

const LOST = Option.some({
  since: SINCE,
  detail: "no route to host",
  asked: true,
});

const WAS_UNKNOWN = Option.some({
  at: SINCE,
  was: {
    outcome: "failed" as const,
    errorClass: Option.some("unknown" as const),
    errorDetail: Option.none(),
    ending: "unknown" as const,
    recordedAt: Option.some(SINCE),
  },
});

const AT_MAC = { hand: MAC, title: "My Mac" };

const NOT_READY: ReadonlyArray<HandReadiness> = [
  ...HandUnavailable.literals.map((reason) => ({
    _tag: "Unavailable" as const,
    reason,
  })),
  ...HandUncertain.literals.map((reason) => ({
    _tag: "Unknown" as const,
    reason,
  })),
];

const SPAWN_REFUSALS: {
  readonly [Tag in HandSpawnRefused["_tag"]]: ReadonlyArray<
    Extract<HandSpawnRefused, { readonly _tag: Tag }>
  >;
} = {
  SubagentHandRefused: HandRefusal.literals.map(
    (reason) => new SubagentHandRefused({ hand: MAC, reason })
  ),
  SubagentHandUnknown: [[], [{ name: MAC, title: "My Mac" }]].map(
    (known) => new SubagentHandUnknown({ hand: HandName.make("pc"), known })
  ),
  SubagentHandFolderUnset: [Option.none(), Option.some("Parser")].map(
    (project) => new SubagentHandFolderUnset({ ...AT_MAC, project })
  ),
  SubagentHandNotReady: NOT_READY.flatMap((readiness) =>
    [Option.none(), Option.some("no route to host")].map(
      (detail) => new SubagentHandNotReady({ ...AT_MAC, readiness, detail })
    )
  ),
  SubagentHandFolderBad: HandFolderProblem.literals.flatMap((problem) =>
    [true, false].map(
      (registered) =>
        new SubagentHandFolderBad({
          ...AT_MAC,
          folder: FOLDER,
          registered,
          problem,
        })
    )
  ),
  SubagentHandFolderBusy: [
    [Option.some("Run the tests")],
    [Option.none()],
    [Option.some("Run the tests"), Option.none()],
  ].map(
    (titles) =>
      new SubagentHandFolderBusy({ ...AT_MAC, folder: FOLDER, titles })
  ),
};

describe("a refusal about a hand", () => {
  it.each(Object.entries(SPAWN_REFUSALS))(
    "%s ends with the rule against running the work elsewhere, whatever its reason",
    (_, refusals) => {
      const texts = refusals.map(handSpawnRefusedText);

      expect(texts.length).toBeGreaterThan(0);
      expect(texts.filter((text) => !text.endsWith(STAY_TEXT))).toStrictEqual(
        []
      );
    }
  );

  it("names a hand's title beside its name only when it shows as something else", () => {
    const text = handSpawnRefusedText(
      new SubagentHandUnknown({
        hand: HandName.make("pc"),
        known: [
          { name: MAC, title: "\u202E" },
          { name: HandName.make("studio"), title: "studio\u200B" },
          { name: HandName.make("shed"), title: "Potting\nshed" },
        ],
      })
    );

    expect(text).toContain(
      'The hands registered: "mac"; "studio"; "shed", titled "Potting shed".'
    );
  });

  it("names the work already in the folder by title", () => {
    const [named, untitled] =
      SPAWN_REFUSALS.SubagentHandFolderBusy.map(handSpawnRefusedText);

    expect(named).toContain("“Run the tests”");
    expect(untitled).toContain("a thread with no title");
  });
});

describe("what a captain reads about a subagent on a hand", () => {
  it.each([
    [
      "a stop not confirmed",
      { activity: "working", run: { stop: "requested" } },
      ["stop requested, not confirmed", "may still be working"],
    ],
    [
      "a lost link",
      { activity: "working", run: { linkLost: LOST } },
      ["link lost", "2026-01-01T10:00:00.000Z", "may be going on there"],
    ],
    [
      "an unknown outcome",
      {
        activity: "failed",
        errorClass: "unknown",
        run: { ending: Option.some("unknown"), leftover: true },
      },
      [
        "outcome unknown",
        "tell the user",
        "My Mac (mac) has not confirmed the end",
        STAY_TEXT,
      ],
    ],
    [
      "a run never started",
      {
        activity: "failed",
        errorClass: "transport_error",
        run: { ending: Option.some("never_started") },
      },
      ["nothing was started", "nothing ran there", STAY_TEXT],
    ],
    [
      "a corrected outcome",
      {
        activity: "idle",
        run: { ending: Option.some("confirmed"), correction: WAS_UNKNOWN },
      },
      [
        "Outcome corrected",
        "first recorded as outcome unknown",
        "how it ended: completed",
        "Nothing was run again",
      ],
    ],
  ] as const satisfies ReadonlyArray<
    readonly [string, Said, ReadonlyArray<string>]
  >)("names the place and says %s", (_, said, phrases) => {
    const text = statusOf(said);

    for (const phrase of [...phrases, "/Users/me/work on My Mac (mac)"]) {
      expect(text).toContain(phrase);
    }
  });

  it("does not call an unknown outcome or a run never started a failure", () => {
    const texts = [
      statusOf({
        activity: "failed",
        errorClass: "unknown",
        run: { ending: Option.some("unknown") },
      }),
      statusOf({
        activity: "failed",
        errorClass: "transport_error",
        run: { ending: Option.some("never_started") },
      }),
    ];

    for (const text of texts) {
      expect(text).not.toMatch(/failed/iu);
    }

    expect(
      statusOf({
        activity: "failed",
        errorClass: "provider_error",
        run: { ending: Option.some("confirmed") },
      })
    ).toContain("failed (provider_error)");
  });

  it.each(HandSendRefusal.literals)(
    "refuses a message (%s) without offering to run the work elsewhere",
    (reason) => {
      const text = onHandText(
        new SubagentOnHand({
          threadId: CHILD,
          subagent: Option.some("Build it"),
          hand: MAC,
          title: Option.some("My Mac"),
          reason,
        })
      );

      expect(text).toContain("on My Mac (mac),");
      expect(text).not.toContain(CHILD);
      expect(text.endsWith(STAY_TEXT)).toBeTruthy();
      expect(text).not.toMatch(/elsewhere|new subagent(?! on the same hand)/u);
    }
  );

  it("says the hand's own Codex chose the model, and names it once known", () => {
    const unknown = statusOf({ activity: "working" });
    const known = statusOf({ activity: "idle", model: "gpt-6-codex" });

    expect(unknown).toContain(
      "its model is chosen by that machine's own Codex"
    );
    expect(unknown).not.toContain("not chosen yet");
    expect(known).toContain(
      "model gpt-6-codex, chosen by that machine's own Codex"
    );
  });

  it("names the place in what a send and a stop give back", () => {
    const about = { childThreadId: CHILD, title: Option.some("Build it") };
    const sent = sendText({
      ...about,
      delivery: "started",
      model: Option.none(),
      freshContext: false,
      onHand: sideOf({ activity: "working" }),
    });
    const stopping = stopText({
      ...about,
      alreadyStopped: false,
      alreadyAsked: false,
      hand: Option.some(MAC),
      onHand: sideOf({
        activity: "working",
        run: { stop: "requested", linkLost: LOST },
      }),
    });

    for (const text of [sent, stopping]) {
      expect(text).toContain("/Users/me/work on My Mac (mac)");
    }

    expect(stopping).toContain("Asked My Mac (mac) to stop");
    expect(stopping).toContain("not confirmed yet");
    expect(stopping).toContain("no route to host");
  });

  it("says a stop was already asked for, and does not claim to ask again", () => {
    const asked = {
      childThreadId: CHILD,
      title: Option.some("Build it"),
      alreadyStopped: false,
      alreadyAsked: true,
    };
    const there = stopText({
      ...asked,
      hand: Option.some(MAC),
      onHand: sideOf({
        activity: "working",
        run: { stop: "requested", linkLost: LOST },
      }),
    });
    const here = stopText({
      ...asked,
      hand: Option.none(),
      onHand: Option.none(),
    });

    expect(there).toContain("My Mac (mac) was not asked again");
    expect(there).toContain("is not confirmed yet");
    expect(there).toContain("no route to host");
    expect(here).toContain("has not stopped yet");

    for (const text of [there, here]) {
      expect(text).toContain("already requested");
      expect(text).not.toMatch(/^(?:Asked|Stopping)/u);
    }
  });
});
