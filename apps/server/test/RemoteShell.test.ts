import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect } from "effect";

import { sshArgs } from "../src/hand/HandLink.ts";
import { bounded, CUT_SHORT, quoted } from "../src/hand/RemoteShell.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const LIMIT = testLimit(60_000);

const firstOf = (files: ReadonlyArray<string>): string | undefined =>
  files.find((file) => existsSync(file));

const inUsualPlaces = (name: string): string | undefined =>
  firstOf([`/bin/${name}`, `/usr/bin/${name}`, `/opt/homebrew/bin/${name}`]);

const installed = (
  found: Readonly<Record<string, string | undefined>>
): ReadonlyArray<readonly [string, string]> =>
  Object.entries(found).flatMap(([name, file]) =>
    file === undefined ? [] : [[name, file] as const]
  );

const SHELLS = installed({
  "this machine's sh": "/bin/sh",
  bash: inUsualPlaces("bash"),
  dash: inUsualPlaces("dash"),
  "busybox ash":
    inUsualPlaces("busybox") ?? firstOf(["/usr/lib/initcpio/busybox"]),
  zsh: inUsualPlaces("zsh"),
});

const STRICT = "a sh whose kill takes no --";

const strictShell = (bash: string): string =>
  [
    `#!${bash}`,
    "kill() {",
    '  case " $* " in *" -- "* | " -s "*" -"*) echo "kill: Illegal option" >&2; return 2 ;; esac',
    '  builtin kill "$@"',
    "}",
    "export -f kill",
    `exec ${bash} "$@"`,
    "",
  ].join("\n");

const TOOLS = ["sleep", "ps", "cat"];

const shellIn = (dir: string, name: string, file: string): string => {
  const shell = path.join(dir, "sh");

  if (name === STRICT) {
    writeFileSync(shell, strictShell(file));
    chmodSync(shell, 0o755);
  } else {
    symlinkSync(file, shell);
  }

  return shell;
};

const withoutSetsid = (dir: string): string => {
  const bin = path.join(dir, "bin");

  mkdirSync(bin);

  for (const tool of TOOLS) {
    const found = inUsualPlaces(tool);

    if (found !== undefined) {
      symlinkSync(found, path.join(bin, tool));
    }
  }

  return bin;
};

const runningWith = (text: string): ReadonlyArray<string> =>
  execFileSync("ps", ["-A", "-o", "command="], { encoding: "utf-8" })
    .split("\n")
    .filter((line) => line.includes(text));

const bash = inUsualPlaces("bash");

const CASES = [
  ...SHELLS,
  ...(bash === undefined ? [] : [[STRICT, bash] as const]),
].flatMap(([name, file], at) =>
  [true, false].map((setsid, also) => ({
    name,
    file,
    setsid,
    seconds: 700_000 + at * 10 + also,
  }))
);

const HOSTILE = [
  "it's",
  "back\\slash",
  "two\\\\slashes",
  "\\'",
  "'\\''",
  "ends in \\",
  "'",
  "''",
  `$(echo no) \`echo no\` "$HOME" \${HOME}`,
  "%s \\n \\x41 \\u0041 !! # ~ * ? [a] {a,b}",
  "; exit 9 & | > < ( )",
  "one\ntwo\tthree",
];

const LOGIN_SHELLS = installed({
  "this machine's sh": "/bin/sh",
  bash,
  dash: inUsualPlaces("dash"),
  zsh: inUsualPlaces("zsh"),
  fish: inUsualPlaces("fish"),
});

const asSshSends = (script: string): string =>
  sshArgs("hand.invalid", script).at(-1) ?? "";

describe("a script with a time limit on a hand", () => {
  it.live.each(CASES)(
    "leaves nothing running under $name, with setsid: $setsid",
    ({ name, file, setsid, seconds }) =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-bounded-");
        const shell = shellIn(dir, name, file);
        const env = {
          ...process.env,
          ...(setsid ? {} : { PATH: withoutSetsid(dir) }),
        };
        const run = (script: string, limit: Duration.Duration) =>
          spawnSync(
            shell,
            ["-c", bounded(script, limit).replaceAll("/bin/sh", shell)],
            { encoding: "utf-8", env, input: "given", timeout: 20_000 }
          );
        const hangs = `sleep ${String(seconds)}`;
        const cut = run(
          `cat; (${hangs}; :) & ${hangs} | cat; :`,
          Duration.seconds(1)
        );
        const leftByCut = runningWith(hangs);
        const quick = run("cat; exit 7", Duration.seconds(seconds));
        const leftByQuick = runningWith(hangs);

        expect([cut.status, cut.stdout]).toStrictEqual([CUT_SHORT, "given"]);
        expect(leftByCut).toStrictEqual([]);
        expect([quick.status, quick.stdout]).toStrictEqual([7, "given"]);
        expect(leftByQuick).toStrictEqual([]);
      }),
    LIMIT
  );
});

const setsid = inUsualPlaces("setsid");

const lateShell = (shell: string): string =>
  [
    `#!${shell}`,
    "kill() {",
    '  builtin kill "$@"',
    "  set -- $? $*",
    '  case "$*" in 1*-KILL\\ -[0-9]*) sleep 1 ;; esac',
    '  return "$1"',
    "}",
    "export -f kill",
    `exec ${shell} "$@"`,
    "",
  ].join("\n");

describe("a script with a time limit that ends at once", () => {
  it.live.runIf(bash !== undefined && setsid !== undefined)(
    "leaves no watcher behind when its group is not made yet the first time it is ended",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-bounded-");
        const shell = path.join(dir, "sh");
        const seconds = 705_317;
        const hangs = `sleep ${String(seconds)}`;

        const bin = path.join(dir, "bin");

        mkdirSync(bin);
        writeFileSync(shell, lateShell(bash ?? ""));
        writeFileSync(
          path.join(bin, "setsid"),
          `#!/bin/sh\ncase "$4" in watch) sleep 0.5 ;; esac\nexec ${setsid ?? ""} "$@"\n`
        );

        for (const file of [shell, path.join(bin, "setsid")]) {
          chmodSync(file, 0o755);
        }

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            spawnSync("pkill", ["-KILL", "-f", hangs]);
          })
        );

        const quick = spawnSync(
          shell,
          [
            "-c",
            bounded("exit 7", Duration.seconds(seconds)).replaceAll(
              "/bin/sh",
              shell
            ),
          ],
          {
            encoding: "utf-8",
            timeout: 20_000,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
          }
        );

        yield* Effect.sleep(Duration.millis(300));

        expect([quick.status, runningWith(hangs)]).toStrictEqual([7, []]);
      }).pipe(Effect.scoped),
    LIMIT
  );
});

describe("a value in a command line for a hand", () => {
  it.live.each(LOGIN_SHELLS)(
    "reaches the script as it is through a login shell: %s",
    ([, file]) =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-quoted-");

        for (const value of HOSTILE) {
          const plain = `printf '%s' ${quoted(value)}`;
          const nested = `/bin/sh -c ${quoted(plain)}`;

          for (const script of [
            plain,
            nested,
            bounded(nested, Duration.seconds(20)),
          ]) {
            const heard = spawnSync(file, ["-c", asSshSends(script)], {
              cwd: dir,
              encoding: "utf-8",
            });

            expect([value, heard.stdout, heard.status]).toStrictEqual([
              value,
              value,
              0,
            ]);
          }
        }

        expect(readdirSync(dir)).toStrictEqual([]);
      }),
    LIMIT
  );
});
