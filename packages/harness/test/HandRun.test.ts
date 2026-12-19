import { ThreadId } from "@cairn/domain/Ids";
import { HandName, HandPath, toolGateOffers } from "@cairn/domain/Types";
import type { HandFolder, PermissionMode } from "@cairn/domain/Types";
import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";

import {
  agentPolicyOf,
  applyLine,
  askSummary,
  endHere,
  modeAccepts,
  newHandRun,
  outcomeOfRun,
  runEndingOf,
  runTokensOf,
} from "../src/hands/HandRun.ts";
import type { HandRunState } from "../src/hands/HandRun.ts";
import type { EditAsk, HandAsk, HandEvent } from "../src/hands/HandWire.ts";

const PLACE: HandFolder = {
  _tag: "HandFolder",
  hand: HandName.make("mac"),
  folder: HandPath.make("/Users/me/work"),
};

const applying = (mode: PermissionMode = "full-access") => ({
  threadId: ThreadId.make("t-hand"),
  place: PLACE,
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

const command = (text: string): HandAsk => ({
  type: "ask",
  ask: "ask-1",
  kind: "command",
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
  began: true,
  processes: { ended: 1, left: 0 },
  changes: { known: false, reason: "no git" },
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

  it("keeps the first ending and still hears the hand's own word later", () => {
    const run = freshRun();

    endHere(
      run,
      {
        outcome: "failed",
        failure: Option.some("unknown"),
        detail: "Outcome unknown. Too long.",
      },
      false,
      1
    );
    expect(run.confirmed).toBeFalsy();

    const late = applyLine(
      run,
      { seq: 1, event: ended("completed") },
      applying()
    );

    expect(late.taken).toBe("applied");
    expect(run.confirmed).toBeTruthy();
    expect(
      Option.map(runEndingOf(run), ({ failure }) => failure)
    ).toStrictEqual(Option.some(Option.some("unknown")));
    expect(outcomeOfRun(run).errorDetail).toStrictEqual(
      Option.some("Outcome unknown. Too long.")
    );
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
  Option.getOrElse(askSummary(PLACE, asked), () => "");

describe("what a hand's request shows", () => {
  it("says so when a long command is cut", () => {
    const text = summaryOf(command("x".repeat(9000)));

    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toContain("Cut here");
    expect(text).toContain("On mac, in /Users/me/work.");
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
