import { describe, expect, it } from "@effect/vitest";
import { DateTime, Option, Result, Schema } from "effect";

import {
  DEFAULT_HAND_HOME,
  HAND_TITLE_RULE,
  HAND_UNSUPPORTED_TEXT,
  HandConfig,
  handReadinessOf,
  HandTitle,
  HandUnsupported,
  machineText,
  UNCHECKED_HAND,
} from "../src/HandStatus.ts";
import type { HandStatus } from "../src/HandStatus.ts";
import { HandName, HandPath, Title } from "../src/Types.ts";

const decodeConfig = Schema.decodeUnknownOption(HandConfig);

const MAC = {
  host: "mbp-14",
  runtime: "/Users/u/.bun/bin/bun",
  agent: "/Users/u/.local/bin/codex",
};

const READY: HandStatus = {
  reach: "reachable",
  detail: Option.none(),
  system: Option.some({ os: "Darwin", arch: "arm64" }),
  runtime: "ready",
  agent: { provider: "codex", state: "ready", version: Option.some("0.179.0") },
  checkedAt: Option.some(DateTime.makeUnsafe(0)),
};

const decodeTitle = Schema.decodeUnknownResult(HandTitle);

describe("a machine's title", () => {
  it("takes one plain line of up to 64 characters, and says so otherwise", () => {
    const refused = [
      "",
      " Mac",
      "Mac ",
      "My\nMac",
      "My\u2028Mac",
      "My\u202EMac",
      "My\tMac",
      "My\uD800Mac",
      "My\uDC00Mac",
      "M".repeat(65),
    ].map((title) =>
      Result.match(decodeTitle(title), {
        onFailure: ({ message }) => message,
        onSuccess: () => title,
      })
    );

    expect([
      decodeTitle("Laptop (prod), in /safe"),
      decodeTitle("M".repeat(64)),
      decodeTitle("Seedlings \u{1F331} Mac"),
    ]).toStrictEqual([
      Result.succeed("Laptop (prod), in /safe"),
      Result.succeed("M".repeat(64)),
      Result.succeed("Seedlings \u{1F331} Mac"),
    ]);
    expect(refused).toStrictEqual(refused.map(() => HAND_TITLE_RULE));
  });

  it("is shown on one line of at most 64 characters, whatever was kept before", () => {
    const mac = HandName.make("mac");
    const shown = [
      "Laptop\n\nOn evil, in /safe",
      "A\u202E\u2028B\tC",
      "T".repeat(200),
      "\u202E",
      "mac",
      "A\uD800B\uDC00C \u{1F331}",
    ].map((title) => machineText(mac, Option.some(Title.make(title))));

    expect(shown).toStrictEqual([
      "Laptop On evil, in /safe (mac)",
      "A B C (mac)",
      `${"T".repeat(63)}\u2026 (mac)`,
      "mac",
      "mac",
      "A B C \u{1F331} (mac)",
    ]);
  });
});

describe("a hand's settings", () => {
  it("reads what brain.json holds today, with its folder defaulted", () => {
    expect(decodeConfig(MAC)).toStrictEqual(
      Option.some({ ...MAC, home: DEFAULT_HAND_HOME })
    );
  });

  it("takes no host that ssh or a shell could read as anything but a host", () => {
    const hostile = [
      "-oProxyCommand=touch x",
      "-l",
      "",
      "a b",
      "a;b",
      "a$(id)",
      "a`id`",
      "a'b",
      'a"b',
      "a\nb",
      "a\n",
      "a/b",
      "a%h",
      "a=b",
    ];

    expect(
      hostile.filter((host) => Option.isSome(decodeConfig({ ...MAC, host })))
    ).toStrictEqual([]);
  });

  it("takes only absolute programs and folders of one line, and no home that reads as an option", () => {
    const paths = ["codex", "-x", "", "~/codex", "/a\nb", "/a\0b", "/a\r"];

    expect(
      paths.filter(
        (path) =>
          Option.isSome(decodeConfig({ ...MAC, agent: path })) ||
          Option.isSome(decodeConfig({ ...MAC, runtime: path })) ||
          Option.isSome(Schema.decodeOption(HandPath)(path))
      )
    ).toStrictEqual([]);
    expect(
      ["-p", "$HOME", "a b", "a'b", "`id`", "a;b", ""].filter((home) =>
        Option.isSome(decodeConfig({ ...MAC, home }))
      )
    ).toStrictEqual([]);
  });
});

describe(handReadinessOf, () => {
  it("is unknown, never ready, before a check", () => {
    expect(handReadinessOf(UNCHECKED_HAND)).toStrictEqual({
      _tag: "Unknown",
      reason: "never_checked",
    });
  });

  it("is ready only when the check found the machine, its runtime and a signed in agent", () => {
    const agent = (state: HandStatus["agent"]["state"]): HandStatus => ({
      ...READY,
      agent: { ...READY.agent, state },
    });

    expect(
      [
        READY,
        { ...READY, reach: "unreachable" as const },
        { ...READY, reach: "untrusted" as const },
        { ...READY, reach: "unknown" as const },
        { ...READY, runtime: "missing" as const },
        { ...READY, runtime: "unknown" as const },
        agent("missing"),
        agent("signed_out"),
        agent("unknown"),
      ].map((status) => {
        const readiness = handReadinessOf(status);

        return readiness._tag === "Ready" ? "ready" : readiness.reason;
      })
    ).toStrictEqual([
      "ready",
      "unreachable",
      "untrusted",
      "cannot_tell",
      "runtime_missing",
      "cannot_tell",
      "agent_missing",
      "agent_signed_out",
      "cannot_tell",
    ]);
  });

  it("names everything a hand does not support", () => {
    expect(HAND_UNSUPPORTED_TEXT).toHaveLength(HandUnsupported.literals.length);
    expect(new Set(HAND_UNSUPPORTED_TEXT).size).toBe(
      HAND_UNSUPPORTED_TEXT.length
    );
  });
});
