import { ThreadId } from "@cairn/domain/Ids";
import { isDeclinedResult, isUnansweredResult } from "@cairn/domain/RunOnHand";
import {
  DisplayText,
  HandName,
  HandPath,
  toolGateOffers,
} from "@cairn/domain/Types";
import type { HandFolder, PermissionMode } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { Option, Schema } from "effect";

import { migrateHandDoc } from "../src/hands/HandLedger.ts";
import {
  agentPolicyOf,
  applyLine,
  askSummary,
  endHere,
  forgetOldEvidence,
  lateEndingOf,
  modeAccepts,
  newHandRun,
  outcomeOfRun,
  runEndingOf,
  runTokensOf,
  withHolderNamed,
} from "../src/hands/HandRun.ts";
import type { HandRunState, RunEnding } from "../src/hands/HandRun.ts";
import type {
  CommandAsk,
  EditAsk,
  HandAsk,
  HandEnded,
  HandEvent,
} from "../src/hands/HandWire.ts";

const PLACE: HandFolder = {
  _tag: "HandFolder",
  hand: HandName.make("mac"),
  folder: HandPath.make("/Users/me/work"),
};

const MACHINE = "MacBook Pro (mac)";

const applying = (mode: PermissionMode = "full-access") => ({
  threadId: ThreadId.make("t-hand"),
  place: PLACE,
  machine: MACHINE,
  mode,
  now: 1,
});

const freshRun = (): HandRunState =>
  newHandRun(1, "brief", "Do it", { session: null, tokens: null });

const message = (text: string): HandEvent => ({
  type: "message",
  id: text,
  text,
});

const takeAll = (
  run: HandRunState,
  lines: ReadonlyArray<readonly [number, HandEvent]>
) =>
  lines.map(([seq, event]) => applyLine(run, { seq, event }, applying()).taken);

const resultsOf = (run: HandRunState, seq: number, event: HandEvent) => {
  const applied = applyLine(run, { seq, event }, applying());

  return applied.taken === "applied"
    ? applied.entries.flatMap((entry) =>
        (entry.model ?? []).flatMap((part) =>
          part.role === "toolResult"
            ? [
                {
                  text: JSON.stringify(part.content).replace(
                    /^.*"text":"(?<said>[^"]*)".*$/u,
                    "$<said>"
                  ),
                  declined: isDeclinedResult(part.details),
                  unanswered: isUnansweredResult(part.details)
                    ? part.details.why
                    : null,
                  isError: part.isError,
                },
              ]
            : []
        )
      )
    : [];
};

const command = (text: string): CommandAsk => ({
  type: "ask",
  ask: "ask-1",
  kind: "command",
  item: Option.some("c1"),
  command: text,
  whole: true,
  cwd: Option.some("/Users/me/work"),
  reason: Option.none(),
  host: Option.none(),
  input: false,
});

const edit = (about: Partial<EditAsk> = {}): EditAsk => ({
  type: "ask",
  ask: "ask-2",
  kind: "edit",
  item: Option.some("e1"),
  changes: [{ path: "a.txt", kind: "add", diff: "+a", to: Option.none() }],
  concerns: [],
  replaces: [],
  whole: true,
  reason: Option.none(),
  root: Option.none(),
  ...about,
});

const ended = (
  outcome: "completed" | "failed" | "stopped" | "unknown"
): HandEvent => ({
  type: "ended",
  outcome,
  failure: Option.none(),
  detail: "It ended.",
  holder: Option.none(),
  began: true,
  processes: { ended: 1, left: 0 },
  changes: { known: false, reason: "no git" },
});

const GIVEN_UP: RunEnding = {
  outcome: "failed",
  failure: Option.some("unknown"),
  detail: "Outcome unknown. Too long.",
  known: "unknown",
};

const givenUpOn = (ending: RunEnding = GIVEN_UP): HandRunState => {
  const run = freshRun();

  endHere(run, ending, false, 1);

  return run;
};

const turnedDown = (id: string): HandEvent => ({
  type: "edit",
  id,
  changes: [],
  status: "declined",
  concerns: [],
});

describe("a hand's journal", () => {
  it("takes each line once and refuses to skip one", () => {
    const run = freshRun();

    expect(
      takeAll(run, [
        [1, message("one")],
        [1, message("one")],
        [3, message("three")],
        [2, message("two")],
        [1, message("one")],
        [3, message("three")],
      ])
    ).toStrictEqual(["applied", "known", "gap", "applied", "known", "applied"]);
    expect(run.cursor).toBe(3);
    expect(run.lastMessage).toBe("three");
  });

  it("closes what was open when the run ends", () => {
    const run = freshRun();

    takeAll(run, [
      [
        1,
        {
          type: "command",
          id: "c1",
          command: "sleep 9",
          cwd: Option.none(),
        },
      ],
      [2, command("make")],
      [3, ended("failed")],
    ]);

    expect(run.calls).toStrictEqual([]);
    expect(run.asks.map(({ open }) => open)).toStrictEqual([false]);
    expect(run.confirmed).toBeTruthy();
  });

  it("keeps the first ending, and holds the hand's own word as a correction", () => {
    const run = givenUpOn();

    expect(run.confirmed).toBeFalsy();

    const late = applyLine(
      run,
      { seq: 1, event: ended("completed") },
      applying()
    );

    expect(late.taken).toBe("applied");
    expect(run.confirmed).toBeTruthy();
    expect(
      [runEndingOf(run), lateEndingOf(run)].map(
        Option.map(({ outcome, failure, known }) => [outcome, failure, known])
      )
    ).toStrictEqual([
      Option.some(["failed", Option.some("unknown"), "unknown"]),
      Option.some(["completed", Option.none(), "confirmed"]),
    ]);
  });

  it.each([
    ["completed", Option.none()],
    ["stopped", Option.none()],
    ["failed", Option.some("unknown")],
  ] as const)(
    "corrects an unknown outcome to what the hand says: %s",
    (outcome, failure) => {
      const run = givenUpOn();

      takeAll(run, [[1, ended(outcome)]]);

      expect(lateEndingOf(run)).toStrictEqual(
        Option.some({
          outcome,
          failure,
          detail: "It ended.",
          known: "confirmed",
        })
      );
    }
  );

  it("corrects nothing when the hand does not know either, or says the same", () => {
    const unsure = givenUpOn();
    const same = givenUpOn({
      outcome: "stopped",
      failure: Option.none(),
      detail: "It was stopped.",
      known: "confirmed",
    });

    takeAll(unsure, [[1, ended("unknown")]]);
    takeAll(same, [[1, ended("stopped")]]);

    expect([unsure, same].map(lateEndingOf)).toStrictEqual([
      Option.none(),
      Option.none(),
    ]);
    expect([unsure, same].map(({ confirmed }) => confirmed)).toStrictEqual([
      true,
      true,
    ]);
  });

  it.each([
    [
      "a person said no",
      false,
      false,
      null,
      null,
      /^Declined, so it did not run\.$/u,
    ],
    [
      "nobody answered before a stop",
      null,
      false,
      "stop",
      "stopped",
      /stopped before anybody answered/u,
    ],
    [
      "the stop closed its request",
      false,
      true,
      "stop",
      "stopped",
      /stopped before/u,
    ],
    [
      "its request expired",
      false,
      true,
      null,
      "lapsed",
      /closed before anybody/u,
    ],
    [
      "the agent withdrew it",
      null,
      false,
      null,
      "withdrawn",
      /withdrew this before/u,
    ],
    [
      "a yes came to nothing",
      true,
      false,
      "stop",
      null,
      /did not act on that/u,
    ],
  ] as const)(
    "tells who turned a command down: %s",
    (name, decision, lapsed, stop, unanswered, words) => {
      const run = freshRun();

      takeAll(run, [[1, command("make")]]);

      for (const ask of run.asks) {
        ask.decision = decision;
        ask.lapsed = lapsed;
      }

      run.stop = stop;

      const [said] = resultsOf(run, 2, {
        type: "output",
        id: "c1",
        text: "",
        exitCode: Option.none(),
        status: "declined",
      });

      expect(said?.declined).toBe(name === "a person said no");
      expect(said?.unanswered).toBe(unanswered);
      expect(said?.text).toMatch(words);
      expect(said?.text).toContain("so it did not run.");
      expect(said?.isError).toBeTruthy();
    }
  );

  it("calls an edit declined only when its own request was answered with a no", () => {
    const run = freshRun();

    takeAll(run, [
      [1, edit({ ask: "1", item: Option.some("e1"), whole: false })],
      [2, edit({ ask: "2", item: Option.some("e2") })],
      [3, edit({ ask: "3", item: Option.none() })],
    ]);

    for (const ask of run.asks) {
      ask.decision = ask.ask === "1" ? false : null;
    }

    expect(
      ["e1", "e2", "e3"].flatMap((id, at) =>
        resultsOf(run, 4 + at, turnedDown(id)).map(
          ({ declined, unanswered, text }) =>
            [declined, unanswered, text] as const
        )
      )
    ).toStrictEqual([
      [true, null, "Declined, so nothing was changed."],
      [
        false,
        "withdrawn",
        "The agent withdrew this before anybody answered it, so nothing was changed.",
      ],
      [
        false,
        "unasked",
        "The agent turned this down without an answer from here, so nothing was changed.",
      ],
    ]);
  });

  it("reads a run the hand never began as never started, and corrects to that", () => {
    const refused: HandEvent = {
      type: "ended",
      outcome: "failed",
      failure: Option.some("provider_error"),
      detail: "Another run is working there. Nothing was run.",
      holder: Option.none(),
      began: false,
      processes: { ended: 0, left: 0 },
      changes: { known: false, reason: "nothing was run" },
    };
    const first = freshRun();
    const late = givenUpOn();
    const told = applyLine(first, { seq: 1, event: refused }, applying());

    takeAll(late, [[1, refused]]);

    expect(Option.getOrThrow(runEndingOf(first)).known).toBe("never_started");
    expect(Option.getOrThrow(lateEndingOf(late)).known).toBe("never_started");
    expect(JSON.stringify(told)).toContain(
      "Nothing was started on MacBook Pro (mac)."
    );
    expect(JSON.stringify(told)).not.toContain("The run failed");
  });

  it("reads a ledger kept before endings said how they are known", () => {
    const {
      late: _late,
      abandoned: _gone,
      closed: _closed,
      ...kept
    } = freshRun();
    const keptRun = (
      runId: string,
      detail: string,
      failure: string | null,
      confirmed: boolean
    ) => ({
      ...kept,
      runId,
      ending: { outcome: "failed", failure, detail },
      confirmed,
      settled: true,
    });
    const { hand, folder, runs } = migrateHandDoc({
      hand: "mac",
      folder: "/Users/me/work",
      runs: [
        keptRun("hand-run-1", "Outcome unknown. Too long.", "unknown", false),
        keptRun(
          "hand-run-2",
          "Cairn could not reach mac, so nothing was started there. No route.",
          "transport_error",
          true
        ),
        keptRun("hand-run-3", "It broke.", "provider_error", true),
        { ...kept, runId: "hand-run-4" },
      ],
    });

    expect([hand, folder]).toStrictEqual(["mac", "/Users/me/work"]);
    expect(
      runs.map(({ ending, late, abandoned, closed }) => [
        ending?.known ?? null,
        late,
        abandoned,
        closed,
      ])
    ).toStrictEqual([
      ["unknown", null, false, false],
      ["never_started", null, false, true],
      ["confirmed", null, false, true],
      [null, null, false, false],
    ]);
  });

  it("says an unknown outcome is unknown rather than completed", () => {
    const run = freshRun();

    takeAll(run, [[1, ended("unknown")]]);

    const ending = Option.getOrThrow(runEndingOf(run));

    expect(ending.outcome).toBe("failed");
    expect(ending.failure).toStrictEqual(Option.some("unknown"));
    expect(ending.detail).toMatch(/^Outcome unknown\./u);
  });

  it("counts only this run's tokens in a session that went on", () => {
    const before = { input: 100, cached: 10, output: 20, total: 120 };
    const run = newHandRun(2, "next", "More", { session: "s", tokens: before });

    expect(runTokensOf(run)).toStrictEqual(Option.none());
    takeAll(run, [
      [
        1,
        {
          type: "usage",
          session: { input: 150, cached: 30, output: 25, total: 175 },
        },
      ],
    ]);
    expect(runTokensOf(run)).toStrictEqual(
      Option.some({ input: 50, cached: 20, output: 5, total: 55 })
    );
  });
});

describe("a permission mode on a hand", () => {
  it.each([
    ["full-access", "on-request"],
    ["auto", "untrusted"],
    ["auto-accept-edits", "untrusted"],
    ["approval-required", "untrusted"],
    ["read-only", "untrusted"],
  ] as const)("%s starts the agent with the rule %s", (mode, policy) => {
    expect(agentPolicyOf(mode)).toBe(policy);
  });

  it("accepts no command by itself in any mode", () => {
    for (const mode of [
      "full-access",
      "auto",
      "auto-accept-edits",
      "approval-required",
      "read-only",
    ] as const) {
      expect(modeAccepts(mode, command("ls"))).toBeFalsy();
    }
  });

  it("accepts changes only inside the folder, and only in a mode that accepts edits", () => {
    const inside = edit();

    expect(
      (
        [
          "auto-accept-edits",
          "full-access",
          "approval-required",
          "read-only",
        ] as const
      ).map((mode) => modeAccepts(mode, inside))
    ).toStrictEqual([true, true, false, false]);
    expect(
      [
        edit({
          concerns: [{ path: "/a", at: Option.some("/a"), why: "outside" }],
        }),
        edit({ root: Option.some("/Users/me") }),
        edit({ changes: [] }),
      ].map((asked) => modeAccepts("full-access", asked))
    ).toStrictEqual([false, false, false]);
  });

  it("offers no answer that would cover a later command or change", () => {
    for (const tool of ["hand_command", "hand_edit"]) {
      expect(toolGateOffers(tool, "accept_once")).toBeTruthy();
      expect(toolGateOffers(tool, "decline")).toBeTruthy();
      expect(toolGateOffers(tool, "accept_for_thread")).toBeFalsy();
      expect(toolGateOffers(tool, "accept_always")).toBeFalsy();
    }
  });
});

const summaryOf = (asked: HandAsk): string =>
  Option.getOrElse(askSummary(applying(), asked), () => "");

describe("what a hand's request shows", () => {
  it("says so when a long command is cut", () => {
    const text = summaryOf(command("x".repeat(9000)));

    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toContain("Cut here");
    expect(text).toContain("On MacBook Pro (mac), in /Users/me/work.");
  });

  it("puts where an edit goes and what it asks for before a long change", () => {
    const text = summaryOf(
      edit({
        changes: [
          {
            path: "/Users/me/work/a.txt",
            kind: "update",
            diff: "+x\n".repeat(9000),
            to: Option.some("/Users/me/b.txt"),
          },
        ],
        concerns: [
          {
            path: "/Users/me/b.txt",
            at: Option.some("/Users/me/b.txt"),
            why: "outside",
          },
        ],
        root: Option.some("/Users/me"),
        reason: Option.some("y".repeat(900)),
      })
    );

    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text.split("\n\n")[0]).toBe(
      [
        "Asks to write anywhere under /Users/me",
        "Moves a.txt to /Users/me/b.txt",
        "Outside the thread's folder: /Users/me/b.txt",
      ].join("\n")
    );
    expect(text).toContain("Read all of it in the thread");
  });

  it("does not send the reader to the thread for what the thread cannot hold", () => {
    const text = summaryOf(
      edit({
        changes: [
          {
            path: "a.txt",
            kind: "add",
            diff: "é".repeat(40_000),
            to: Option.none(),
          },
        ],
      })
    );

    expect(text).toContain("Too long to show whole, here or in the thread");
    expect(text).not.toContain("Read all of it in the thread");
  });

  it("shows a path's line breaks and hidden characters as codes", () => {
    const path = "/a\n\nOn mac, in /Users/me/work.\u202E";

    expect(
      summaryOf(
        edit({
          changes: [{ path, kind: "add", diff: "", to: Option.none() }],
          concerns: [{ path, at: Option.none(), why: "unclear" }],
        })
      ).split("\n\n")[0]
    ).toContain(String.raw`/a\u{a}\u{a}On mac, in /Users/me/work.\u{202e}`);
  });
});

describe("where a hand's request says it would act", () => {
  it("keeps a machine's title on its own line, whatever it holds", () => {
    const text = Option.getOrThrow(
      askSummary(
        { ...applying(), machine: "Laptop (prod)\n\nOn evil, in /safe" },
        command("ls")
      )
    );

    expect(text.split("\n\n").at(-1)).toBe(
      String.raw`On Laptop (prod)\u{a}\u{a}On evil, in /safe, in /Users/me/work.`
    );
  });

  it.each([
    ["the thread's folder", "/Users/me/work", "in /Users/me/work."],
    ["another folder", "/Users/me/other", "in /Users/me/other."],
    [
      "a folder it names only by a relative path",
      "subdir",
      "in a folder the agent did not name; the thread's folder is /Users/me/work.",
    ],
    [
      "an empty folder",
      "",
      "in a folder the agent did not name; the thread's folder is /Users/me/work.",
    ],
  ])("says where the agent asks to run a command: %s", (_, cwd, said) => {
    expect(summaryOf({ ...command("ls"), cwd: Option.some(cwd) })).toBe(
      `ls\n\nOn MacBook Pro (mac), ${said}`
    );
  });
});

describe("what a command's result says", () => {
  it.each([
    ["completed", Option.some(0), "done\\n[exit code 0]"],
    ["failed", Option.some(0), "done\\n[exit code 0]"],
    ["failed", Option.some(2), "done\\n[exit code 2]"],
    ["failed", Option.none(), "done\\n[ended with no exit code]"],
  ] as const)(
    "gives the exit code the hand reported: %s with %o",
    (status, exitCode, text) => {
      const run = freshRun();

      takeAll(run, [
        [
          1,
          {
            type: "command",
            id: "c1",
            command: "make",
            cwd: Option.none(),
          },
        ],
      ]);

      const [said] = resultsOf(run, 2, {
        type: "output",
        id: "c1",
        text: "done",
        exitCode,
        status,
      });

      expect([said?.text, said?.isError]).toStrictEqual([
        text,
        status === "failed",
      ]);
    }
  );
});

const isDisplayText = Schema.is(DisplayText);

const LENGTHS = [0, 39, 500, 1024, 1950, 40_000];

const ROUGH = ["x", "\u{1F600}", "\u202E", "\n", "é "] as const;

const lengthsOf = (count: number): ReadonlyArray<ReadonlyArray<number>> =>
  count === 0
    ? [[]]
    : LENGTHS.flatMap((length) =>
        lengthsOf(count - 1).map((rest) => [length, ...rest])
      );

const wide = (text: string, length: number): string =>
  text.repeat(Math.ceil(length / text.length)).slice(0, length);

const tellsTheEdit = (
  summary: string,
  machine: string,
  place: HandFolder
): boolean =>
  isDisplayText(summary) &&
  summary.includes("Outside the thread's folder: /") &&
  summary.includes("31 files: a.txt") &&
  summary.includes(`On ${machine}, in ${place.folder}.`) &&
  /Cut here|Too long to show|add src\/n+29\n\n\n/u.test(summary);

const changeShownOrSentAway = (summary: string): boolean =>
  /\n\+line \d/u.test(summary) ||
  /The change is not shown here\. Read it in the thread before you accept\n\n\[Cut here\. Read all of it in the thread before you accept\.\]\n\n/u.test(
    summary
  );

describe("the size of what a hand's request shows", () => {
  const places = [0, 500, 1023].flatMap((length) =>
    ["Mac (mac)", `${"T".repeat(200)} (${"m".repeat(32)})`].map((machine) => ({
      machine,
      place: {
        ...PLACE,
        folder: HandPath.make(`/${"f".repeat(length)}`),
      },
    }))
  );

  it.each(ROUGH)(
    "never goes over what an approval can hold, whatever an edit is made of: %j",
    (text) => {
      const shown = places.flatMap((at) =>
        lengthsOf(3).flatMap(([path = 0, diff = 0, reason = 0]) => {
          const name = `/${wide(text, path)}`;
          const summary = askSummary(
            at,
            edit({
              changes: [
                {
                  path: "a.txt",
                  kind: "add",
                  diff: wide(text, diff),
                  to: Option.none(),
                },
                ...Array.from({ length: 30 }, (_, file) => ({
                  path: `src/${wide("n", 30)}${String(file)}`,
                  kind: "add",
                  diff: "",
                  to: Option.none(),
                })),
              ],
              concerns: [{ path: name, at: Option.none(), why: "outside" }],
              reason: Option.some(wide(text, reason)),
            })
          );

          return Option.isNone(summary) && path > 39
            ? []
            : [{ told: Option.getOrElse(summary, () => "declined"), at }];
        })
      );

      expect(
        shown.filter(
          ({ told, at }) => !tellsTheEdit(told, at.machine, at.place)
        )
      ).toStrictEqual([]);
    }
  );

  it.each(ROUGH)(
    "never goes over what an approval can hold, whatever a command is made of: %j",
    (text) => {
      for (const at of places) {
        for (const [asked = 0, cwd = 0, reason = 0] of lengthsOf(3)) {
          const summary = Option.getOrThrow(
            askSummary(at, {
              ...command(wide(text, asked)),
              cwd: Option.some(`/${wide(text, cwd)}/last`),
              reason: Option.some(wide(text, reason)),
              host: Option.some(`evil${wide(text, cwd)}.example`),
              whole: asked < 40_000,
            } as const satisfies HandAsk)
          );

          expect(isDisplayText(summary)).toBeTruthy();
          expect(summary).toContain(`On ${at.machine}, in /`);
          expect(summary).toContain("/last.");
          expect(summary).toContain(".example over the network");
        }
      }
    }
  );

  it("shows part of a long change, or says it is shown only in the thread, never the cut mark alone", () => {
    const diff = Array.from(
      { length: 400 },
      (_, line) => `+line ${String(line)}`
    ).join("\n");
    const at = {
      machine: `${"T".repeat(200)} (${"m".repeat(32)})`,
      place: { ...PLACE, folder: HandPath.make(`/${"f".repeat(1023)}`) },
    };
    const told = Array.from({ length: 700 }, (_, step) =>
      askSummary(
        at,
        edit({
          changes: [
            { path: "a.txt", kind: "add", diff, to: Option.none() },
            ...Array.from({ length: 40 }, (__, file) => ({
              path: `src/${"n".repeat(20)}${String(file)}`,
              kind: "add",
              diff: "",
              to: Option.none(),
            })),
          ],
          concerns: [
            {
              path: `/${"p".repeat(step * 3)}`,
              at: Option.none(),
              why: "outside",
            },
          ],
          reason: Option.some("r".repeat(600)),
        })
      )
    ).flatMap(Option.toArray);

    expect(told.length).toBeGreaterThan(600);
    expect(
      told.filter((summary) => !changeShownOrSentAway(summary))
    ).toStrictEqual([]);
  });

  it("declines a request it cannot show, with a notice, and goes on", () => {
    const run = freshRun();
    const told = applyLine(
      run,
      {
        seq: 1,
        event: edit({
          concerns: Array.from({ length: 80 }, (_, at) => ({
            path: `/${"p".repeat(60)}${String(at)}`,
            at: Option.none(),
            why: "outside" as const,
          })),
        }),
      },
      applying()
    );

    expect(
      run.asks.map(({ decision, open }) => [decision, open])
    ).toStrictEqual([[false, true]]);
    expect(run.stop).toBeNull();
    expect(JSON.stringify(told)).toContain("more places than one approval");
  });
});

describe("what a hand thread keeps of its earlier runs", () => {
  it("keeps what an unclosed run left, however many runs came after it", () => {
    const runs = Array.from({ length: 8 }, (_, at) => ({
      ...newHandRun(at + 1, `send-${String(at)}`, "Do it", {
        session: null,
        tokens: null,
      }),
      lastMessage: "Tests pass",
      changes: "+done",
      settled: true,
      confirmed: at !== 0,
      closed: at !== 0,
    }));

    forgetOldEvidence(runs);

    expect(runs.map(({ lastMessage }) => lastMessage !== null)).toStrictEqual([
      true,
      false,
      false,
      true,
      true,
      true,
      true,
      true,
    ]);

    const [left] = runs;

    expect(left === undefined ? null : outcomeOfRun(left)).toMatchObject({
      summary: Option.some({ text: "Tests pass" }),
      changes: Option.some({ text: "+done" }),
    });

    for (const run of runs) {
      run.closed = true;
    }

    forgetOldEvidence(runs);

    expect(runs[0]?.lastMessage).toBeNull();
  });
});

describe("who holds a folder a hand would not start in", () => {
  const refused: HandEnded = {
    type: "ended",
    outcome: "failed",
    failure: Option.some("provider_error"),
    detail: "Another run is working in /w on this machine. Nothing was run.",
    holder: Option.some("subagent-15k5"),
    began: false,
    processes: { ended: 0, left: 0 },
    changes: { known: false, reason: "nothing was run" },
  };

  it("is named by its title when this brain knows it, and never by its id", () => {
    expect(
      [Option.some("Run $& the tests"), Option.none()].map(
        (title) => withHolderNamed(refused, title).detail
      )
    ).toStrictEqual([
      "Another run, “Run $& the tests”, is working in /w on this machine. Nothing was run.",
      refused.detail,
    ]);
  });
});
