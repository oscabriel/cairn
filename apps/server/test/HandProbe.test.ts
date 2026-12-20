import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { HandConfig } from "@cairn/domain/HandStatus";
import { HandPath } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Layer, Option } from "effect";

import { SshProgram } from "../src/hand/HandLink.ts";
import {
  discoveryOf,
  HandProbe,
  HandProbeLimit,
} from "../src/hand/HandProbe.ts";
import {
  goOffline,
  handMachine,
  isRunning,
  refuseLinks,
  sayOfLogin,
} from "./HandKit.ts";
import type { Machine } from "./HandKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const LIMIT = testLimit(60_000);

const probeWith = (ssh: string, limit = Duration.seconds(20)) =>
  HandProbe.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(SshProgram, ssh),
        Layer.succeed(HandProbeLimit, limit)
      )
    )
  );

const configOf = (
  machine: Machine,
  overrides: Partial<HandConfig> = {}
): HandConfig =>
  HandConfig.make({
    host: "hand.invalid",
    runtime: machine.runtime,
    agent: machine.codex,
    home: machine.home,
    ...overrides,
  });

const checkOf = (
  machine: Machine,
  overrides: Partial<HandConfig> = {},
  folder: string = machine.work,
  limit?: Duration.Duration
) =>
  Effect.gen(function* () {
    const probe = yield* HandProbe;

    return yield* probe.check(
      configOf(machine, overrides),
      Option.some(HandPath.make(folder))
    );
  }).pipe(Effect.provide(probeWith(machine.ssh, limit)));

const program = (file: string, body: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
};

interface LoginDirs {
  readonly home: string;
  readonly bin: string;
  readonly empty: string;
}

const discoverWith = Effect.fnUntraced(function* (
  profile: (dirs: LoginDirs) => ReadonlyArray<string>,
  prepare: (dirs: LoginDirs) => void = () => {},
  limit?: Duration.Duration
) {
  const dir = yield* tempDir("cairn-discover-");
  const dirs: LoginDirs = {
    home: path.join(dir, "home"),
    bin: path.join(dir, "my bin"),
    empty: path.join(dir, "empty"),
  };
  const ssh = path.join(dir, "ssh");
  const shell = path.join(dir, "shell");

  mkdirSync(dirs.home);
  mkdirSync(dirs.empty);
  program(path.join(dirs.bin, "bun"), "exit 0");
  program(path.join(dirs.bin, "node"), "echo 1");
  program(path.join(dirs.bin, "codex"), "exit 0");
  prepare(dirs);
  program(
    shell,
    [...profile(dirs), "for last; do :; done", 'eval "$last"'].join("\n")
  );
  program(
    ssh,
    [
      `export HOME='${dirs.home}' SHELL='${shell}'`,
      "for last; do :; done",
      'exec /bin/sh -c "$last"',
    ].join("\n")
  );

  const found = yield* Effect.gen(function* () {
    const probe = yield* HandProbe;

    return yield* probe.discover("hand.invalid");
  }).pipe(Effect.provide(probeWith(ssh, limit)));

  return { found, ...dirs };
});

describe(HandProbe, () => {
  it.live(
    "finds a machine, its system, its runtime, a signed in agent and a git folder",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const { report, folder } = yield* checkOf(machine);

        expect(report).toMatchObject({
          reach: "reachable",
          detail: Option.none(),
          runtime: "ready",
          agent: {
            provider: "codex",
            state: "ready",
            version: Option.some("0.179.0"),
          },
        });
        expect(Option.isSome(report.system)).toBeTruthy();
        expect(folder).toStrictEqual({
          _tag: "Found",
          info: {
            folder: machine.work,
            isGit: true,
            branch: Option.some("main"),
          },
        });
        expect(existsSync(machine.home)).toBeFalsy();
      }),
    LIMIT
  );

  it.live(
    "tells a signed out agent, a missing one and one it cannot read apart",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;

        yield* sayOfLogin(machine, "signed_out");

        const signedOut = yield* checkOf(machine);

        yield* sayOfLogin(machine, "garbled");

        const garbled = yield* checkOf(machine);
        const missing = yield* checkOf(machine, {
          agent: path.join(machine.dir, "nowhere"),
        });
        const folder = yield* checkOf(machine, { agent: machine.work });

        yield* sayOfLogin(machine, "signed_in");

        const runtime = yield* checkOf(machine, {
          runtime: path.join(machine.work, "README"),
        });

        expect(
          [signedOut, garbled, missing, folder].map(
            ({ report }) => report.agent.state
          )
        ).toStrictEqual(["signed_out", "unknown", "missing", "missing"]);
        expect(runtime.report).toMatchObject({
          reach: "reachable",
          runtime: "missing",
          agent: { state: "ready" },
        });
      }),
    LIMIT
  );

  it.live(
    "tells an unreachable machine from one SSH does not trust, and claims nothing else of either",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const untrusted = [
          "Host key verification failed.",
          "No ED25519 host key is known for mbp-14 and you have requested strict checking.\r\nHost key verification failed.",
          "@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.",
          "u@mbp-14: Permission denied (publickey).",
        ];
        const unreachable = [
          "ssh: connect to host mbp-14 port 22: Connection refused",
          "ssh: connect to host mbp-14 port 22: Connection timed out",
          "ssh: Could not resolve hostname mbp-14: Name or service not known",
          "Connection timed out during banner exchange",
          "kex_exchange_identification: Connection closed by remote host",
        ];
        const reachOf = (said: string) =>
          Effect.andThen(refuseLinks(machine, said), checkOf(machine));
        const seen = yield* Effect.forEach(
          [...untrusted, ...unreachable],
          reachOf
        );

        expect(seen.map(({ report }) => report.reach)).toStrictEqual([
          ...untrusted.map(() => "untrusted"),
          ...unreachable.map(() => "unreachable"),
        ]);

        for (const { report, folder } of seen) {
          expect(report).toMatchObject({
            system: Option.none(),
            runtime: "unknown",
            agent: { state: "unknown" },
          });
          expect(folder).toStrictEqual({ _tag: "Unknown" });
        }

        expect(Option.getOrThrow(seen[0]?.report.detail ?? Option.none())).toBe(
          "Host key verification failed. The brain's own SSH setup must trust this machine and be let in by it. Set that up on the brain's host; Cairn does not change it."
        );
        expect(Option.getOrThrow(seen[4]?.report.detail ?? Option.none())).toBe(
          unreachable[0]
        );
      }),
    LIMIT
  );

  it.live(
    "says what it could not tell when the check stops half way",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;

        yield* sayOfLogin(machine, "hanging");

        const halfway = yield* checkOf(
          machine,
          {},
          machine.work,
          Duration.seconds(2)
        );

        yield* goOffline(machine);

        const offline = yield* checkOf(machine);

        expect(halfway.report).toMatchObject({
          reach: "reachable",
          detail: Option.some("The check did not finish in time."),
          runtime: "ready",
          agent: { state: "unknown" },
        });
        expect(offline.report.reach).toBe("unreachable");
      }),
    LIMIT
  );

  it.live(
    "leaves nothing running on the machine when a check or a search hangs",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const pids = path.join(machine.dir, "pids");
        const hangs = [
          `echo $$ >> '${pids}'`,
          `sleep 300 & echo $! >> '${pids}'`,
          "sleep 300",
        ].join("\n");
        const agent = path.join(machine.dir, "slow", "codex");

        yield* Effect.sync(() => {
          program(agent, hangs);
        });

        const { report } = yield* checkOf(
          machine,
          { agent },
          machine.work,
          Duration.seconds(2)
        );
        const { found } = yield* discoverWith(
          () => [hangs],
          () => {},
          Duration.seconds(2)
        );
        const started = readFileSync(pids, "utf-8")
          .trim()
          .split("\n")
          .map(Number);

        expect(report).toMatchObject({
          reach: "reachable",
          detail: Option.some("The check did not finish in time."),
          agent: { state: "unknown" },
        });
        expect(Option.getOrThrow(found.detail)).toContain("did not finish");
        expect(started).toHaveLength(4);
        expect(started.filter(isRunning)).toStrictEqual([]);
      }),
    LIMIT
  );

  it.live(
    "cannot tell about a host that lets the brain in and then refuses the command",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const seen = yield* Effect.forEach(
          [
            "exec request failed on channel 0",
            "shell request failed on channel 0",
            "something nobody has seen before",
          ],
          (said) => Effect.andThen(refuseLinks(machine, said), checkOf(machine))
        );

        expect(seen.map(({ report }) => report.reach)).toStrictEqual([
          "unknown",
          "unknown",
          "unknown",
        ]);
        expect(
          Option.getOrThrow(seen[0]?.report.detail ?? Option.none())
        ).toContain("SSH connected, but");
        expect(
          Option.getOrThrow(seen[2]?.report.detail ?? Option.none())
        ).toContain("something nobody has seen before");
      }),
    LIMIT
  );

  it.live(
    "tells a missing folder, a file and a folder without git apart",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const plain = path.join(machine.dir, "plain folder");

        yield* Effect.sync(() => {
          mkdirSync(plain);
        });

        const found = yield* Effect.forEach(
          [
            path.join(machine.dir, "missing"),
            path.join(machine.work, "README"),
            plain,
          ],
          (folder) => checkOf(machine, {}, folder)
        );

        expect(found.map(({ folder }) => folder)).toStrictEqual([
          { _tag: "Missing" },
          { _tag: "NotDirectory" },
          {
            _tag: "Found",
            info: { folder: plain, isGit: false, branch: Option.none() },
          },
        ]);
      }),
    LIMIT
  );

  it.live(
    "runs nothing written into a path, and hands ssh the host as a host",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const dir = yield* tempDir("cairn-hostile-");
        const seen = path.join(dir, "args");
        const ssh = path.join(dir, "ssh");
        const mark = path.join(dir, "ran");
        const hostile = [
          `/x'; touch ${mark}; '`,
          `/x$(touch ${mark})`,
          `/x\`touch ${mark}\``,
          `/x" ; touch ${mark} ; "`,
          `/x && touch ${mark}`,
          `/-x --help`,
          `/x\\'; touch ${mark}; #`,
        ];

        writeFileSync(
          ssh,
          `#!/bin/sh\nprintf '%s\\0' "$@" > '${seen}'\nfor last; do :; done\nexec /bin/sh -c "$last"\n`
        );
        chmodSync(ssh, 0o755);

        for (const value of hostile) {
          const { report, folder } = yield* checkOf(
            { ...machine, ssh },
            { runtime: value, agent: value },
            value
          );

          expect(report).toMatchObject({
            reach: "reachable",
            runtime: "missing",
            agent: { state: "missing" },
          });
          expect(folder).toStrictEqual({ _tag: "Missing" });
        }

        const args = readFileSync(seen, "utf-8").split("\0").slice(0, -1);
        const end = args.indexOf("--");

        expect(readdirSync(dir).toSorted()).toStrictEqual(["args", "ssh"]);
        expect(args.slice(end + 1, -1)).toStrictEqual(["hand.invalid"]);
        expect(args).toHaveLength(end + 3);
        expect(args.slice(0, end)).toStrictEqual(
          expect.arrayContaining([
            "BatchMode=yes",
            "StrictHostKeyChecking=yes",
            "UpdateHostKeys=no",
            "ConnectTimeout=5",
          ])
        );
      }),
    LIMIT
  );

  it.live(
    "finds the programs a login shell can reach, through whatever else that shell prints",
    () =>
      Effect.gen(function* () {
        const { found, bin } = yield* discoverWith((dirs) => [
          'printf "Welcome back"',
          'echo "cairn-probe path-agent /not/said/by/cairn"',
          'echo "cairn-path /not/this/one" ; echo noise >&2',
          `export PATH='${[dirs.bin, "relative", dirs.empty, "/usr/bin", "/bin"].join(":")}'`,
        ]);

        expect(found).toMatchObject({
          reach: "reachable",
          detail: Option.none(),
        });
        expect(Option.isSome(found.system)).toBeTruthy();
        expect(found.runtimes.slice(0, 2)).toStrictEqual([
          path.join(bin, "bun"),
          path.join(bin, "node"),
        ]);
        expect(found.agents[0]).toBe(path.join(bin, "codex"));
        expect(found.agents).not.toContain("/not/said/by/cairn");
      }),
    LIMIT
  );

  it.live(
    "finds programs in the usual places when the login shell does not name them, and leaves out a Node that cannot run the hand's program",
    () =>
      Effect.gen(function* () {
        const { found, home } = yield* discoverWith(
          ({ empty }) => [`export PATH='${empty}:/usr/bin:/bin'`],
          ({ home: at }) => {
            program(path.join(at, ".bun", "bin", "bun"), "exit 0");
            program(path.join(at, ".local", "bin", "node"), "echo 0");
          }
        );

        expect(found.runtimes).toContain(path.join(home, ".bun", "bin", "bun"));
        expect(found.runtimes).not.toContain(
          path.join(home, ".local", "bin", "node")
        );
        expect(found.agents).not.toContain(path.join(home, "codex"));
      }),
    LIMIT
  );

  it.live(
    "keeps what it found when the login shell hangs, and says the search was cut short",
    () =>
      Effect.gen(function* () {
        const { found, home } = yield* discoverWith(
          () => ["exec sleep 60"],
          ({ home: at }) => {
            program(path.join(at, ".bun", "bin", "bun"), "exit 0");
          },
          Duration.seconds(3)
        );

        expect(found.reach).toBe("reachable");
        expect(Option.getOrThrow(found.detail)).toContain("did not finish");
        expect(found.runtimes).toContain(path.join(home, ".bun", "bin", "bun"));
      }),
    LIMIT
  );

  it("drops every answer that is not a plain absolute path, and caps how many it takes", () => {
    const found = discoveryOf("hand.invalid", {
      out: [
        "cairn-probe reached yes",
        "cairn-probe os Darwin",
        "cairn-probe arch arm64",
        "cairn-probe path-agent codex",
        "cairn-probe path-agent ../codex",
        "cairn-probe path-agent /opt/co\u001B[31mdex",
        `cairn-probe path-agent /${"x".repeat(2000)}`,
        "cairn-probe path-agent /opt/homebrew/bin/codex",
        "cairn-probe known-agent /opt/homebrew/bin/codex",
        ...Array.from(
          { length: 40 },
          (_, at) => `cairn-probe path-runtime /opt/${String(at)}/bun`
        ),
        "cairn-probe finished yes",
      ].join("\n"),
      err: "",
      end: { _tag: "Exited", code: 0 },
    });

    expect(found).toMatchObject({
      reach: "reachable",
      system: Option.some({ os: "Darwin", arch: "arm64" }),
      agents: ["/opt/homebrew/bin/codex"],
    });
    expect(found.runtimes).toHaveLength(8);
  });

  it.live(
    "finds nothing on a machine it cannot reach or that SSH does not trust",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const discover = Effect.gen(function* () {
          const probe = yield* HandProbe;

          return yield* probe.discover("hand.invalid");
        }).pipe(Effect.provide(probeWith(machine.ssh)));

        yield* refuseLinks(machine, "Host key verification failed.");

        const untrusted = yield* discover;

        yield* goOffline(machine);

        const unreachable = yield* discover;

        expect([untrusted.reach, unreachable.reach]).toStrictEqual([
          "untrusted",
          "unreachable",
        ]);

        for (const found of [untrusted, unreachable]) {
          expect(found).toMatchObject({
            system: Option.none(),
            runtimes: [],
            agents: [],
          });
        }
      }),
    LIMIT
  );

  it.live(
    "cannot tell when ssh itself does not start",
    () =>
      Effect.gen(function* () {
        const machine = yield* handMachine;
        const { report } = yield* checkOf({
          ...machine,
          ssh: path.join(machine.dir, "no-ssh"),
        });

        expect(report.reach).toBe("unknown");
      }),
    LIMIT
  );
});
