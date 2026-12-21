import type {
  HandDiscovery,
  HandFolderListing,
} from "@cairn/domain/HandRequests";
import {
  HandFact,
  HandProgramPath,
  UNKNOWN_HAND_AGENT,
} from "@cairn/domain/HandStatus";
import type {
  HandAgent,
  HandConfig,
  HandFolderInfo,
  HandReport,
} from "@cairn/domain/HandStatus";
import { BranchName, DisplayText, HandPath } from "@cairn/domain/Types";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { sshArgs, SshProgram } from "./HandLink.ts";
import { bounded, CUT_SHORT, quoted } from "./RemoteShell.ts";

const MARK = "cairn-probe";

const SSH_FAILED = 255;

const TEXT_KEPT = 8000;

export const LISTING_KEPT = 256 * 1024;

export const LISTINGS_AT_ONCE = 4;

export const FOLDERS_LISTED = 300;

const DETAIL_KEPT = 300;

const CONNECT_WITHIN = Duration.seconds(5);

export class HandProbeLimit extends Context.Reference<Duration.Duration>(
  "cairn/server/hand/HandProbeLimit",
  { defaultValue: () => Duration.seconds(8) }
) {}

export type FolderFinding =
  | { readonly _tag: "Found"; readonly info: HandFolderInfo }
  | { readonly _tag: "Missing" }
  | { readonly _tag: "NotDirectory" }
  | { readonly _tag: "Unknown" };

export interface HandFindings {
  readonly report: HandReport;
  readonly folder: FolderFinding;
}

export type ListedFolders = Omit<HandFolderListing, "name">;

export type ListingFinding =
  | { readonly _tag: "Listed"; readonly listing: ListedFolders }
  | { readonly _tag: "Missing" }
  | { readonly _tag: "NotDirectory" }
  | { readonly _tag: "Unreadable" }
  | { readonly _tag: "Unfinished"; readonly timedOut: boolean };

export interface BrowseFindings {
  readonly report: Pick<HandReport, "reach" | "detail">;
  readonly folder: ListingFinding;
}

type ProbeEnd =
  | { readonly _tag: "Exited"; readonly code: number }
  | { readonly _tag: "TimedOut" }
  | { readonly _tag: "NotStarted" };

export interface Heard {
  readonly out: string;
  readonly err: string;
  readonly end: ProbeEnd;
}

const SAY = `say() { printf "\\n${MARK} %s %s\\n" "$1" "$2"; }`;

const folderScript = (folder: HandPath): ReadonlyArray<string> => [
  `f=${quoted(folder)}`,
  'if [ -d "$f" ]; then say folder found; if [ "$(git -C "$f" rev-parse --is-inside-work-tree 2>/dev/null)" = true ]; then say git yes; say branch "$(git -C "$f" symbolic-ref --quiet --short HEAD 2>/dev/null)"; else say git no; fi; elif [ -e "$f" ]; then say folder not_directory; else say folder missing; fi',
];

export const probeScript = (
  hand: HandConfig,
  folder: Option.Option<HandPath>
): string =>
  [
    SAY,
    "say reached yes",
    'say os "$(uname -s)"',
    'say arch "$(uname -m)"',
    `r=${quoted(hand.runtime)}`,
    'if [ -f "$r" ] && [ -x "$r" ]; then say runtime ready; else say runtime missing; fi',
    ...Option.match(folder, { onNone: () => [], onSome: folderScript }),
    `a=${quoted(hand.agent)}`,
    'if [ -f "$a" ] && [ -x "$a" ]; then say version "$("$a" --version 2>/dev/null </dev/null | head -n 1)"; if login="$("$a" login status 2>&1 </dev/null)"; then answer=in; else answer=out; fi; if [ "$answer" = in ] && printf "%s\\n" "$login" | grep -q "^Logged in"; then say agent ready; elif [ "$answer" = out ] && printf "%s\\n" "$login" | grep -q "^Not logged in"; then say agent signed_out; else say agent unknown; fi; else say agent missing; fi',
    "exit 0",
  ].join("; ");

const KNOWN_FOLDERS = [
  '"$HOME/.bun/bin"',
  '"$HOME/.local/bin"',
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  '"$HOME/.volta/bin"',
  '"$HOME/.npm-global/bin"',
  '"$HOME/.cargo/bin"',
  '"$HOME"/.nvm/versions/node/*/bin',
  "/Applications/Codex.app/Contents/Resources",
].join(" ");

const PATH_MARK = "cairn-path";

const PRINT_PATH = `exec /bin/sh -c ${quoted(`printf "\\n${PATH_MARK} %s\\n" "$PATH"`)}`;

export const DISCOVER_SCRIPT = [
  SAY,
  "say reached yes",
  'say os "$(uname -s)"',
  'say arch "$(uname -m)"',
  'runs() { [ -f "$1" ] && [ -x "$1" ]; }',
  'strips() { [ "$("$1" -p "process.features.typescript ? 1 : 0" 2>/dev/null </dev/null)" = 1 ]; }',
  'look() { case "$2" in /*) ;; *) return 0 ;; esac; if runs "$2/bun"; then say "$1-runtime" "$2/bun"; fi; if runs "$2/node" && strips "$2/node"; then say "$1-runtime" "$2/node"; fi; if runs "$2/codex"; then say "$1-agent" "$2/codex"; fi; return 0; }',
  `for d in ${KNOWN_FOLDERS}; do look known "$d"; done`,
  `p="$("\${SHELL:-/bin/sh}" -l -c ${quoted(PRINT_PATH)} 2>/dev/null </dev/null | sed -n "s/^${PATH_MARK} //p" | tail -n 1)"`,
  "set -f",
  "IFS=:",
  'for d in $p; do look path "$d"; done',
  "say finished yes",
  "exit 0",
].join("; ");

const LIST_MARK = "cairn-folders";

export const BROWSE_SCRIPT = [
  `say() { printf "\\000${LIST_MARK} %s %s\\000" "$1" "$2"; }`,
  "say reached yes",
  'f=""',
  "IFS= read -r f",
  'if [ -z "$f" ]; then f="$HOME"; fi',
  'say asked "$f"',
  'if [ ! -d "$f" ]; then if [ -e "$f" ]; then say folder not_directory; else case "$(LC_ALL=C ls -d -- "$f/." 2>&1)" in *": No such file or directory" | *": Not a directory" | *": File name too long") say folder missing ;; *) say folder unreadable ;; esac; fi; exit 0; fi',
  'if ! cd -P -- "$f" 2>/dev/null || ! ls -f . >/dev/null 2>&1; then say folder unreadable; exit 0; fi',
  "say folder found",
  'say real "$(pwd -P)"',
  "n=0",
  `for d in ./*/; do [ -d "$d" ] || continue; n=$((n + 1)); if [ "$n" -gt ${String(FOLDERS_LISTED)} ]; then say more yes; break; fi; name="\${d#./}"; name="\${name%/}"; if [ -e "$d.git" ]; then say repo "$name"; else say plain "$name"; fi; done`,
  "say finished yes",
  "exit 0",
].join("; ");

const decodeFact = Schema.decodeUnknownOption(HandFact);

const decodeProgramPath = Schema.decodeUnknownOption(HandProgramPath);

const decodeBranch = Schema.decodeUnknownOption(BranchName);

const decodeAgentState = Schema.decodeUnknownOption(
  Schema.Literals(["ready", "signed_out", "missing"])
);

const decodeRuntime = Schema.decodeUnknownOption(
  Schema.Literals(["ready", "missing"])
);

const AFTER_LOGIN =
  /(?:exec|shell|subsystem) request failed|PTY allocation request failed/iu;

const UNREACHABLE =
  /could not resolve|name or service not known|no route to host|network is unreachable|host is (?:down|unreachable)|connection (?:refused|reset|timed out|closed by)|operation timed out|connect to (?:host|address) |timeout, server|banner exchange|(?:kex|ssh)_exchange_identification|broken pipe/iu;

const UNTRUSTED =
  /host key verification failed|remote host identification has changed|no \S+ host key is known|host key for .* has changed|no matching host key|permission denied \(|permission denied, please|too many authentication failures|no supported authentication methods/iu;

const UNTRUSTED_TEXT =
  "The brain's own SSH setup must trust this machine and be let in by it. Set that up on the brain's host; Cairn does not change it.";

const readable = (text: string): string =>
  text
    .replaceAll(/\p{Cc}+/gu, " ")
    .trim()
    .slice(-DETAIL_KEPT);

const lastLine = (text: string): string =>
  text
    .split("\n")
    .map(readable)
    .findLast((line) => line !== "") ?? "";

const detailOf = (text: string): Option.Option<DisplayText> =>
  text === "" ? Option.none() : Option.some(DisplayText.make(text));

const blankReport = (
  reach: HandReport["reach"],
  detail: string
): HandReport => ({
  reach,
  detail: detailOf(detail),
  system: Option.none(),
  runtime: "unknown",
  agent: UNKNOWN_HAND_AGENT,
});

const saidIn = (out: string): ReadonlyArray<readonly [string, string]> =>
  out.split("\n").flatMap((line) => {
    const [mark, key, ...rest] = line.split(" ");

    return mark === MARK && key !== undefined
      ? [[key, rest.join(" ").trim()] as const]
      : [];
  });

const factsOf = (out: string): ReadonlyMap<string, string> =>
  new Map(saidIn(out));

const folderOf = (
  facts: ReadonlyMap<string, string>,
  asked: Option.Option<HandPath>
): FolderFinding => {
  if (Option.isNone(asked)) {
    return { _tag: "Unknown" };
  }

  switch (facts.get("folder") ?? "unknown") {
    case "found": {
      return facts.has("git")
        ? {
            _tag: "Found",
            info: {
              folder: asked.value,
              isGit: facts.get("git") === "yes",
              branch: decodeBranch(facts.get("branch")),
            },
          }
        : { _tag: "Unknown" };
    }
    case "missing": {
      return { _tag: "Missing" };
    }
    case "not_directory": {
      return { _tag: "NotDirectory" };
    }
    default: {
      return { _tag: "Unknown" };
    }
  }
};

const agentOf = (facts: ReadonlyMap<string, string>): HandAgent => ({
  provider: "codex",
  state: Option.getOrElse(
    decodeAgentState(facts.get("agent")),
    () => "unknown" as const
  ),
  version: decodeFact(
    /\d+\.\d+[\w.+-]{0,40}/u.exec(facts.get("version") ?? "")?.[0]
  ),
});

const couldNotRun = (said: string): HandReport =>
  blankReport(
    "unknown",
    `SSH connected, but the check could not run there: ${said}`
  );

const isCutShort = ({ end }: Heard): boolean =>
  end._tag === "TimedOut" || (end._tag === "Exited" && end.code === CUT_SHORT);

const reachedReport = (
  facts: ReadonlyMap<string, string>,
  heard: Heard
): HandReport => {
  const os = decodeFact(facts.get("os"));
  const arch = decodeFact(facts.get("arch"));

  return {
    reach: "reachable",
    detail: facts.has("agent")
      ? Option.none()
      : detailOf(
          isCutShort(heard)
            ? "The check did not finish in time."
            : "The connection ended before the check did."
        ),
    system: Option.all({ os, arch }),
    runtime: Option.getOrElse(
      decodeRuntime(facts.get("runtime")),
      () => "unknown" as const
    ),
    agent: agentOf(facts),
  };
};

const unreachedReport = ({ err, end }: Heard): HandReport => {
  if (end._tag === "NotStarted") {
    return blankReport("unknown", "SSH could not start on the brain's host.");
  }

  if (end._tag === "TimedOut") {
    return blankReport("unreachable", "It did not answer in time.");
  }

  const said = lastLine(err);

  if (end.code !== SSH_FAILED) {
    return couldNotRun(said || `exit code ${String(end.code)}`);
  }

  if (AFTER_LOGIN.test(err)) {
    return couldNotRun(said);
  }

  if (UNTRUSTED.test(err)) {
    return blankReport("untrusted", `${said} ${UNTRUSTED_TEXT}`);
  }

  return UNREACHABLE.test(err)
    ? blankReport("unreachable", said)
    : blankReport(
        "unknown",
        `SSH failed, and Cairn cannot tell whether it reached the machine: ${said || "it did not say why"}`
      );
};

export const findingsOf = (
  heard: Heard,
  folder: Option.Option<HandPath>
): HandFindings => {
  const facts = factsOf(heard.out);

  return facts.has("reached")
    ? { report: reachedReport(facts, heard), folder: folderOf(facts, folder) }
    : { report: unreachedReport(heard), folder: { _tag: "Unknown" } };
};

const PROGRAMS_KEPT = 8;

const PROGRAM_PATH_KEPT = 1024;

const CONTROL = /\p{Cc}/u;

const programsIn = (
  said: ReadonlyArray<readonly [string, string]>,
  what: "runtime" | "agent"
): ReadonlyArray<HandConfig["runtime"]> =>
  [
    ...new Set(
      [`path-${what}`, `known-${what}`].flatMap((wanted) =>
        said.flatMap(([key, value]) =>
          key === wanted &&
          value.length <= PROGRAM_PATH_KEPT &&
          !CONTROL.test(value)
            ? Option.toArray(decodeProgramPath(value))
            : []
        )
      )
    ),
  ].slice(0, PROGRAMS_KEPT);

const unfinishedSearch = (heard: Heard): string =>
  isCutShort(heard)
    ? "The search did not finish in time, so more may be there."
    : "The connection ended before the search did, so more may be there.";

export const discoveryOf = (
  host: HandConfig["host"],
  heard: Heard
): HandDiscovery => {
  const said = saidIn(heard.out);
  const facts = new Map(said);

  if (!facts.has("reached")) {
    const { reach, detail } = unreachedReport(heard);

    return {
      host,
      reach,
      detail,
      system: Option.none(),
      runtimes: [],
      agents: [],
    };
  }

  return {
    host,
    reach: "reachable",
    detail: facts.has("finished")
      ? Option.none()
      : detailOf(unfinishedSearch(heard)),
    system: Option.all({
      os: decodeFact(facts.get("os")),
      arch: decodeFact(facts.get("arch")),
    }),
    runtimes: programsIn(said, "runtime"),
    agents: programsIn(said, "agent"),
  };
};

const decodeFolder = Schema.decodeOption(HandPath);

const LIST_RECORD = new RegExp(
  `^${LIST_MARK} (?<key>[a-z]+) (?<value>.*)$`,
  "su"
);

const listedIn = (out: string): ReadonlyArray<readonly [string, string]> =>
  out
    .split("\0")
    .slice(0, -1)
    .flatMap((record) => {
      const { key, value } = LIST_RECORD.exec(record)?.groups ?? {};

      return key === undefined || value === undefined
        ? []
        : [[key, value] as const];
    });

const isSaid = (facts: ReadonlyMap<string, string>, key: string): boolean =>
  facts.get(key) === "yes";

const tidied = (folder: string): string =>
  folder.replaceAll(/\/{2,}/gu, "/").replace(/(?<=.)\/$/u, "");

const hasDotSegment = (folder: string): boolean =>
  folder.split("/").some((part) => part === "." || part === "..");

const placeInListing = (
  facts: ReadonlyMap<string, string>
): Option.Option<HandPath> => {
  const asked = facts.get("asked") ?? "";

  return decodeFolder(
    tidied(hasDotSegment(asked) ? (facts.get("real") ?? "") : asked)
  );
};

const LOST_IN_DECODING = "\uFFFD";

const insideOf = (folder: HandPath, name: string): Option.Option<HandPath> =>
  name.includes(LOST_IN_DECODING)
    ? Option.none()
    : decodeFolder(folder === "/" ? `/${name}` : `${folder}/${name}`);

const parentOf = (folder: HandPath): Option.Option<HandPath> =>
  folder === "/"
    ? Option.none()
    : decodeFolder(folder.slice(0, folder.lastIndexOf("/")) || "/");

const listingOf = (heard: Heard): ListingFinding => {
  const said = listedIn(heard.out);
  const facts = new Map(said);
  const unfinished: ListingFinding = {
    _tag: "Unfinished",
    timedOut: isCutShort(heard),
  };

  switch (facts.get("folder") ?? "unknown") {
    case "missing": {
      return { _tag: "Missing" };
    }
    case "not_directory": {
      return { _tag: "NotDirectory" };
    }
    case "unreadable": {
      return { _tag: "Unreadable" };
    }
    case "found": {
      return Option.match(
        Option.filter(placeInListing(facts), () => isSaid(facts, "finished")),
        {
          onNone: () => unfinished,
          onSome: (path) => ({
            _tag: "Listed",
            listing: {
              path,
              parent: parentOf(path),
              folders: said
                .flatMap(([key, name]) =>
                  key === "repo" || key === "plain"
                    ? Option.toArray(
                        Option.map(insideOf(path, name), (inside) => ({
                          name,
                          path: inside,
                          isRepo: key === "repo",
                        }))
                      )
                    : []
                )
                .toSorted((left, right) => left.name.localeCompare(right.name)),
              hasMore: isSaid(facts, "more"),
            },
          }),
        }
      );
    }
    default: {
      return unfinished;
    }
  }
};

export const browseFindingsOf = (heard: Heard): BrowseFindings =>
  isSaid(new Map(listedIn(heard.out)), "reached")
    ? {
        report: { reach: "reachable", detail: Option.none() },
        folder: listingOf(heard),
      }
    : {
        report: unreachedReport(heard),
        folder: { _tag: "Unfinished", timedOut: isCutShort(heard) },
      };

const listen = (
  stream: ChildProcessSpawner.ChildProcessHandle["stdout"],
  keep: (text: string) => void
) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runForEach((text) =>
      Effect.sync(() => {
        keep(text);
      })
    )
  );

interface Asking {
  readonly given: "ignore" | Stream.Stream<Uint8Array>;
  readonly kept: number;
}

const PLAIN_ASKING: Asking = { given: "ignore", kept: TEXT_KEPT };

export class HandProbe extends Context.Service<
  HandProbe,
  {
    check(
      hand: HandConfig,
      folder: Option.Option<HandPath>
    ): Effect.Effect<HandFindings>;
    discover(host: HandConfig["host"]): Effect.Effect<HandDiscovery>;
    browse(
      host: HandConfig["host"],
      folder: Option.Option<HandPath>
    ): Effect.Effect<BrowseFindings>;
  }
>()("cairn/server/hand/HandProbe") {
  static readonly layer = Layer.effect(
    HandProbe,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const ssh = yield* SshProgram;
      const limit = yield* HandProbeLimit;
      const listings = yield* Semaphore.make(LISTINGS_AT_ONCE);

      const ask = Effect.fnUntraced(function* (
        host: HandConfig["host"],
        script: string,
        { given, kept }: Asking = PLAIN_ASKING
      ) {
        let out = "";
        let err = "";

        const end = yield* Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make(
              ssh,
              [...sshArgs(host, bounded(script, limit), CONNECT_WITHIN)],
              { stdin: given, killSignal: "SIGKILL" }
            )
          );

          yield* Effect.all(
            [
              listen(handle.stdout, (text) => {
                if (out.length < kept) {
                  out = `${out}${text}`.slice(0, kept);
                }
              }),
              listen(handle.stderr, (text) => {
                err = `${err}${text}`.slice(-TEXT_KEPT);
              }),
            ],
            { concurrency: 2, discard: true }
          );

          return {
            _tag: "Exited",
            code: Number(yield* handle.exitCode),
          } satisfies ProbeEnd;
        }).pipe(
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: Duration.sum(limit, CONNECT_WITHIN),
            orElse: () => Effect.succeed<ProbeEnd>({ _tag: "TimedOut" }),
          }),
          Effect.catchTag("PlatformError", (cause) =>
            Effect.logWarning("ssh could not run to check a hand", cause).pipe(
              Effect.as<ProbeEnd>({ _tag: "NotStarted" })
            )
          )
        );

        return { out, err, end } satisfies Heard;
      });

      const check = Effect.fn("HandProbe.check")(function* (
        hand: HandConfig,
        folder: Option.Option<HandPath>
      ) {
        return findingsOf(
          yield* ask(hand.host, probeScript(hand, folder)),
          folder
        );
      });

      const discover = Effect.fn("HandProbe.discover")(function* (
        host: HandConfig["host"]
      ) {
        return discoveryOf(host, yield* ask(host, DISCOVER_SCRIPT));
      });

      const browse = Effect.fn("HandProbe.browse")(function* (
        host: HandConfig["host"],
        folder: Option.Option<HandPath>
      ) {
        const line = `${Option.getOrElse(folder, () => "")}\n`;

        return browseFindingsOf(
          yield* listings.withPermit(
            ask(host, BROWSE_SCRIPT, {
              given: Stream.make(line).pipe(Stream.encodeText),
              kept: LISTING_KEPT,
            })
          )
        );
      });

      return HandProbe.of({ check, discover, browse });
    })
  );
}
