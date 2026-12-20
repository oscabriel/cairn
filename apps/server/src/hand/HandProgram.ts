import { spawn, spawnSync } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const PROTOCOL = 1;

const MARKER = "CAIRN_HAND_RUN";

const SUPERVISE_TICK_MS = 200;

const SERVE_TICK_MS = 100;

const ALIVE_EVERY_MS = 3000;

const CLAIM_GRACE_MS = 15_000;

const REPLY_LIMIT_MS = 60_000;

const INTERRUPT_GRACE_MS = 3000;

const TERM_GRACE_MS = 2000;

const END_LIMIT_MS = 20_000;

const GIT_LIMIT_MS = 120_000;

const OUTPUT_HEAD = 8000;

const OUTPUT_TAIL = 24_000;

const DIFF_LIMIT = 48_000;

const TEXT_LIMIT = 60_000;

const PROPOSAL_LIMIT = 200_000;

const START_WINDOW_MS = 60_000;

const LINK_LIMIT = 40;

const LISTED_FILES = 200;

const DISABLED_FEATURES = [
  "apps",
  "plugins",
  "remote_plugin",
  "hooks",
  "multi_agent",
  "request_permissions_tool",
  "exec_permission_approvals",
  "skill_mcp_dependency_install",
  "tool_suggest",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "in_app_browser",
  "computer_use",
  "image_generation",
];

type Json =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

interface JsonObject {
  readonly [key: string]: Json;
}

interface Spec {
  readonly thread: string;
  readonly run: string;
  readonly agent: string;
  readonly folder: string;
  readonly text: string;
  readonly session: string | null;
  readonly policy: "untrusted" | "on-request";
}

interface Process {
  readonly pid: number;
  readonly parent: number;
  readonly group: number;
  readonly birth: string;
}

interface Change {
  readonly path: string;
  readonly kind: string;
  readonly diff: string;
  readonly to: string | null;
}

interface Concern {
  readonly path: string;
  readonly at: string | null;
  readonly why: "outside" | "git" | "codex" | "unclear";
}

interface Proposal {
  readonly changes: ReadonlyArray<Change>;
  readonly stamp: string;
  readonly concerns: ReadonlyArray<Concern>;
  readonly replaces: ReadonlyArray<string>;
  readonly leads: ReadonlyArray<string | null>;
  readonly whole: boolean;
}

type Ending = "completed" | "failed" | "stopped" | "unknown";

interface Ended {
  readonly outcome: Ending;
  readonly failure:
    | "usage_limit"
    | "provider_error"
    | "transport_error"
    | "unknown"
    | null;
  readonly detail: string;
  readonly began: boolean;
}

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isList = (value: Json | undefined): value is ReadonlyArray<Json> =>
  Array.isArray(value);

const objectOf = (value: Json | undefined): JsonObject =>
  isObject(value) ? value : {};

const listOf = (value: Json | undefined): ReadonlyArray<Json> =>
  isList(value) ? value : [];

const textOf = (value: Json | undefined): string | null =>
  typeof value === "string" ? value : null;

const countOf = (value: Json | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;

const readJson = (text: string): Json =>
  // oxlint-disable-next-line typescript/no-unsafe-return
  JSON.parse(text);

const parse = (line: string): JsonObject | null => {
  try {
    const value = readJson(line);

    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};

const clockNow = (): number =>
  // oxlint-disable-next-line automation/no-ambient-nondeterminism
  Date.now();

const nowText = (): string =>
  // oxlint-disable-next-line automation/no-ambient-nondeterminism
  new Date().toISOString();

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const errorCode = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "";

const cut = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit)}\n[cut]`;

const cutMiddle = (text: string): string =>
  text.length <= OUTPUT_HEAD + OUTPUT_TAIL
    ? text
    : `${text.slice(0, OUTPUT_HEAD)}\n[${String(text.length - OUTPUT_HEAD - OUTPUT_TAIL)} characters cut]\n${text.slice(-OUTPUT_TAIL)}`;

const digest = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

const writeDurably = (file: string, text: string, flag: "wx" | "a"): void => {
  const fd = fs.openSync(file, flag, 0o600);

  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

const readIfThere = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "utf-8");
  } catch {
    return null;
  }
};

const linuxProcesses = (): ReadonlyArray<Process> =>
  fs.readdirSync("/proc").flatMap((name) => {
    const pid = Number(name);

    if (!Number.isInteger(pid)) {
      return [];
    }

    const stat = readIfThere(`/proc/${name}/stat`);

    if (stat === null) {
      return [];
    }

    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const [state, parent, group] = fields;

    return state === "Z" || state === "X"
      ? []
      : [
          {
            pid,
            parent: Number(parent),
            group: Number(group),
            birth: fields[19] ?? "",
          },
        ];
  });

const PS_LINE =
  /^\s*(?<pid>\d+)\s+(?<parent>\d+)\s+(?<group>\d+)\s+(?<state>\S+)\s+(?<birth>.+?)\s*$/u;

const psProcesses = (): ReadonlyArray<Process> => {
  const listed = spawnSync(
    "/bin/ps",
    ["-axww", "-o", "pid=,ppid=,pgid=,stat=,lstart="],
    {
      encoding: "utf-8",
      env: { LC_ALL: "C", TZ: "UTC" },
      maxBuffer: 32 * 1024 * 1024,
    }
  );

  if (listed.status !== 0) {
    throw new Error("ps could not list this machine's processes");
  }

  return listed.stdout.split("\n").flatMap((line) => {
    const found = PS_LINE.exec(line)?.groups;

    return found === undefined || found.state?.startsWith("Z") === true
      ? []
      : [
          {
            pid: Number(found.pid),
            parent: Number(found.parent),
            group: Number(found.group),
            birth: found.birth ?? "",
          },
        ];
  });
};

const BOOT =
  readIfThere("/proc/sys/kernel/random/boot_id")?.trim() ??
  spawnSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
    encoding: "utf-8",
  }).stdout.trim();

const processesNow = (): ReadonlyArray<Process> =>
  (process.platform === "linux" ? linuxProcesses() : psProcesses()).map(
    (found) => ({ ...found, birth: `${BOOT}:${found.birth}` })
  );

const identityOf = ({
  pid,
  birth,
}: {
  readonly pid: number;
  readonly birth: string;
}): string => `${String(pid)}@${birth}`;

const markedPids = (marker: string): ReadonlySet<number> => {
  const wanted = `${MARKER}=${marker}`;

  if (process.platform === "linux") {
    return new Set(
      fs.readdirSync("/proc").flatMap((name) => {
        const pid = Number(name);
        const environment = Number.isInteger(pid)
          ? readIfThere(`/proc/${name}/environ`)
          : null;

        return environment !== null && environment.split("\0").includes(wanted)
          ? [pid]
          : [];
      })
    );
  }

  const listed = spawnSync("/bin/ps", ["-axEww", "-o", "pid=,command="], {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });

  return new Set(
    listed.stdout
      .split("\n")
      .filter((line) => line.split(" ").includes(wanted))
      .map((line) => Number(line.trim().split(" ")[0]))
      .filter((pid) => Number.isInteger(pid))
  );
};

interface Claim {
  readonly pid: number;
  readonly birth: string;
  readonly run: string;
  readonly recovers: boolean;
}

const claimsIn = (
  folder: string
): ReadonlyArray<{ readonly at: number; readonly claim: Claim | null }> => {
  if (!fs.existsSync(folder)) {
    return [];
  }

  return fs
    .readdirSync(folder)
    .map(Number)
    .filter((at) => Number.isInteger(at))
    .toSorted((left, right) => left - right)
    .map((at) => {
      const held = parse(readIfThere(path.join(folder, String(at))) ?? "");
      const run = textOf(held?.run);
      const birth = textOf(held?.birth);

      return {
        at,
        claim:
          held === null || run === null || birth === null
            ? null
            : {
                pid: countOf(held.pid),
                birth,
                run,
                recovers: held.recovers === true,
              },
      };
    });
};

const isAlive = (claim: Claim, now: ReadonlyArray<Process>): boolean =>
  now.some((found) => identityOf(found) === identityOf(claim));

const ownClaim = (run: string, recovers: boolean): Claim => {
  const self = processesNow().find(({ pid }) => pid === process.pid);

  if (self === undefined) {
    throw new Error("this program could not find itself among the processes");
  }

  return { pid: self.pid, birth: self.birth, run, recovers };
};

const claimAt = (folder: string, at: number, claim: Claim): boolean => {
  const staged = path.join(folder, `.${String(process.pid)}-${String(at)}`);

  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.rmSync(staged, { force: true });
  writeDurably(staged, JSON.stringify(claim), "wx");

  try {
    fs.linkSync(staged, path.join(folder, String(at)));

    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      return false;
    }

    throw error;
  } finally {
    fs.rmSync(staged, { force: true });
  }
};

interface RunFiles {
  readonly id: string;
  readonly folder: string;
  readonly spec: string;
  readonly journal: string;
  readonly control: string;
  readonly owners: string;
  readonly processes: string;
  readonly refused: string;
}

const runFilesOf = (home: string, id: string): RunFiles => {
  const folder = path.join(home, "runs", id);

  return {
    id,
    folder,
    spec: path.join(folder, "spec.json"),
    journal: path.join(folder, "journal.jsonl"),
    control: path.join(folder, "control.jsonl"),
    owners: path.join(folder, "owners"),
    processes: path.join(folder, "processes.jsonl"),
    refused: path.join(home, "refused", id),
  };
};

const runIdOf = (thread: string, run: string): string =>
  digest(`${thread}\n${run}`);

const isRefused = (files: RunFiles): boolean => fs.existsSync(files.refused);

const refuseRun = (files: RunFiles): void => {
  const folder = path.dirname(files.refused);

  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeDurably(files.refused, `${nowText()}\n`, "a");

  const fd = fs.openSync(folder, "r");

  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

const linesIn = (file: string): ReadonlyArray<JsonObject> =>
  (readIfThere(file) ?? "").split("\n").flatMap((line) => {
    const found = parse(line);

    return found === null ? [] : [found];
  });

const journalLines = (files: RunFiles): ReadonlyArray<JsonObject> =>
  linesIn(files.journal);

const highestIn = (lines: ReadonlyArray<JsonObject>): number =>
  Math.max(0, ...lines.map((line) => countOf(line.seq)));

const hasEnded = (lines: ReadonlyArray<JsonObject>): boolean =>
  lines.some((line) => objectOf(line.event).type === "ended");

interface Journal {
  write(event: JsonObject): void;
  intact(): boolean;
}

const openJournal = (files: RunFiles): Journal => {
  const before = readIfThere(files.journal) ?? "";
  const fd = fs.openSync(files.journal, "a", 0o600);
  const { ino } = fs.fstatSync(fd);
  let seq = highestIn(journalLines(files));

  if (before !== "" && !before.endsWith("\n")) {
    fs.writeSync(fd, "\n");
  }

  let { size } = fs.fstatSync(fd);

  return {
    write: (event) => {
      seq += 1;
      size += fs.writeSync(
        fd,
        `${JSON.stringify({ seq, at: nowText(), event })}\n`
      );
      fs.fsyncSync(fd);
    },
    intact: () => {
      try {
        const found = fs.statSync(files.journal);

        return found.ino === ino && found.size >= size;
      } catch {
        return false;
      }
    },
  };
};

interface Tracker {
  readonly look: () => ReadonlyArray<Process>;
  readonly endAll: (limitMs: number) => Promise<{
    readonly ended: number;
    readonly left: number;
  }>;
  readonly follow: (pid: number) => void;
}

const signal = (pid: number, name: "SIGTERM" | "SIGKILL"): void => {
  try {
    process.kill(pid, name);
  } catch (error) {
    if (errorCode(error) !== "ESRCH") {
      console.error(`could not signal ${String(pid)}: ${errorText(error)}`);
    }
  }
};

const trackerOf = (
  files: RunFiles,
  initial: ReadonlyArray<JsonObject>
): Tracker => {
  const known = new Map<string, Process>();

  for (const line of initial) {
    const found = {
      pid: countOf(line.pid),
      parent: countOf(line.parent),
      group: countOf(line.group),
      birth: textOf(line.birth) ?? "",
    };

    known.set(identityOf(found), found);
  }

  const note = (found: Process): void => {
    const identity = identityOf(found);

    if (known.has(identity) || found.pid === process.pid) {
      return;
    }

    known.set(identity, found);

    if (fs.existsSync(files.folder)) {
      fs.appendFileSync(files.processes, `${JSON.stringify(found)}\n`, {
        mode: 0o600,
      });
    }
  };

  const groupsAmong = (now: ReadonlyArray<Process>): ReadonlySet<number> => {
    const births = new Map(now.map(({ pid, birth }) => [pid, birth]));

    return new Set(
      [...known.values()]
        .filter(
          ({ pid, group, birth }) =>
            pid === group &&
            birth.startsWith(`${BOOT}:`) &&
            (births.get(pid) ?? birth) === birth
        )
        .map(({ group }) => group)
    );
  };

  const look = (marked: ReadonlySet<number> = new Set()) => {
    const now = processesNow();
    let grown = true;

    while (grown) {
      const before = known.size;
      const groups = groupsAmong(now);
      const pids = new Set(
        now
          .filter((found) => known.has(identityOf(found)))
          .map(({ pid }) => pid)
      );

      for (const found of now) {
        if (
          pids.has(found.parent) ||
          groups.has(found.group) ||
          marked.has(found.pid)
        ) {
          note(found);
        }
      }

      grown = known.size > before;
    }

    return now.filter((found) => known.has(identityOf(found)));
  };

  const lookEverywhere = () => look(markedPids(files.id));

  const endAll = async (limitMs: number) => {
    const started = performance.now();
    const ended = new Set<string>();
    let alive = lookEverywhere();

    while (alive.length > 0 && performance.now() - started < limitMs) {
      const name =
        performance.now() - started < TERM_GRACE_MS
          ? ("SIGTERM" as const)
          : ("SIGKILL" as const);

      for (const group of new Set(alive.map((found) => found.group))) {
        if (alive.some(({ pid }) => pid === group)) {
          signal(-group, name);
        }
      }

      for (const found of alive) {
        ended.add(identityOf(found));
        signal(found.pid, name);
      }

      // oxlint-disable-next-line eslint/no-await-in-loop
      await delay(SUPERVISE_TICK_MS);
      alive = lookEverywhere();
    }

    return { ended: ended.size, left: alive.length };
  };

  return {
    look: () => look(),
    endAll,
    follow: (pid) => {
      const found = processesNow().find((one) => one.pid === pid);

      if (found !== undefined) {
        note(found);
      }
    },
  };
};

const environmentFor = (marker: string): NodeJS.ProcessEnv => {
  const dropped = new Set(["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]);

  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !dropped.has(name) && !name.startsWith("GIT_")
      )
    ),
    [MARKER]: marker,
  };
};

type Snapshot =
  | { readonly kind: "tree"; readonly tree: string }
  | { readonly kind: "none"; readonly reason: string };

const gitIn = (
  folder: string,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv
) =>
  spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd: folder,
      encoding: "utf-8",
      env: { ...environment, GIT_OPTIONAL_LOCKS: "0" },
      maxBuffer: 64 * 1024 * 1024,
      timeout: GIT_LIMIT_MS,
    }
  );

const gitStore = (files: RunFiles, folder: string) => {
  const environment = environmentFor(files.id);
  const located = gitIn(
    folder,
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
      "--git-path",
      "index",
    ],
    environment
  );

  if (located.status !== 0) {
    return null;
  }

  const [objects = "", index = ""] = located.stdout.trim().split("\n");
  const ownIndex = path.join(files.folder, "index");
  const ownObjects = path.join(files.folder, "objects");

  fs.mkdirSync(ownObjects, { recursive: true });

  if (!fs.existsSync(ownIndex) && fs.existsSync(index)) {
    fs.copyFileSync(index, ownIndex);
  }

  return {
    ...environment,
    GIT_INDEX_FILE: ownIndex,
    GIT_OBJECT_DIRECTORY: ownObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
  };
};

const snapshotOf = (files: RunFiles, folder: string): Snapshot => {
  const store = gitStore(files, folder);

  if (store === null) {
    return { kind: "none", reason: "the folder is not in a git repository" };
  }

  const added = gitIn(folder, ["add", "-A", "--", "."], store);
  const tree = gitIn(folder, ["write-tree"], store);

  return added.status === 0 && tree.status === 0
    ? { kind: "tree", tree: tree.stdout.trim() }
    : {
        kind: "none",
        reason: `git could not read the folder: ${cut((added.stderr || tree.stderr || "no message").trim(), 300)}`,
      };
};

const changesSince = (
  files: RunFiles,
  folder: string,
  before: Snapshot
): JsonObject => {
  if (before.kind === "none") {
    return { known: false, reason: before.reason };
  }

  const after = snapshotOf(files, folder);

  if (after.kind === "none") {
    return { known: false, reason: after.reason };
  }

  const store = gitStore(files, folder) ?? environmentFor(files.id);
  const between = [before.tree, after.tree, "--", "."];
  const safe = [
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--find-renames",
  ];
  const counted = gitIn(
    folder,
    ["diff", ...safe, "--numstat", ...between],
    store
  );
  const full = gitIn(folder, ["diff", ...safe, ...between], store);

  if (counted.status !== 0 || full.status !== 0) {
    return { known: false, reason: "git could not compare the folder" };
  }

  const names = counted.stdout.split("\n").filter((line) => line !== "");

  return {
    known: true,
    files: names.length,
    listed: names.slice(0, LISTED_FILES),
    diff: full.stdout.slice(0, DIFF_LIMIT),
    truncated: full.stdout.length > DIFF_LIMIT,
  };
};

const commandRules = (folder: string): ReadonlyArray<string> => {
  const codexHome = process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
  const roots = [path.join(codexHome, "rules"), "/etc/codex/rules"];
  let at = folder;

  while (path.dirname(at) !== at) {
    roots.push(path.join(at, ".codex", "rules"));
    at = path.dirname(at);
  }

  return roots
    .filter((root) => fs.existsSync(root))
    .flatMap((root) =>
      fs
        .readdirSync(root)
        .filter((name) => name.endsWith(".rules"))
        .map((name) => path.join(root, name))
    )
    .filter((file) =>
      (readIfThere(file) ?? "")
        .split("\n")
        .some((line) => line.trim() !== "" && !line.trim().startsWith("#"))
    );
};

const switchedOff = DISABLED_FEATURES.flatMap((name) => ["--disable", name]);

const mcpSwitches = (
  spec: Spec,
  environment: NodeJS.ProcessEnv
): ReadonlyArray<string> => {
  const listed = spawnSync(
    spec.agent,
    [...switchedOff, "mcp", "list", "--json"],
    {
      cwd: spec.folder,
      encoding: "utf-8",
      env: environment,
      timeout: REPLY_LIMIT_MS,
    }
  );

  if (listed.status !== 0) {
    throw new Error(
      `Codex could not list its MCP servers: ${cut((listed.stderr ?? "").trim() || errorText(listed.error ?? "no message"), 500)}`
    );
  }

  return listOf(readJson(listed.stdout)).flatMap((server) => {
    const name = textOf(objectOf(server).name) ?? "";

    if (!/^[\w-]+$/u.test(name)) {
      throw new Error(
        `Codex has an MCP server named ${JSON.stringify(name)}, which cannot be switched off by name`
      );
    }

    return ["-c", `mcp_servers.${name}.enabled=false`];
  });
};

const trustFor = (
  config: JsonObject,
  folder: string,
  environment: NodeJS.ProcessEnv
): JsonObject => {
  const known = objectOf(config.projects);
  const real = fs.realpathSync(folder);
  const located = gitIn(
    folder,
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    environment
  );
  const shared = located.status === 0 ? located.stdout.trim() : "";
  const places = path.basename(shared) === ".git" ? [path.dirname(shared)] : [];
  const level =
    [folder, real, ...places]
      .map((place) => textOf(objectOf(known[place]).trust_level))
      .find((found) => found !== null) ?? "untrusted";

  return Object.fromEntries(
    [folder, real].map((place) => [place, { trust_level: level }])
  );
};

interface Rpc {
  readonly request: (method: string, params: JsonObject) => Promise<JsonObject>;
  readonly reply: (id: Json, result: JsonObject) => void;
  readonly refuse: (id: Json, message: string) => void;
  readonly notify: (method: string) => void;
}

interface RpcHandlers {
  readonly onRequest: (id: Json, method: string, params: JsonObject) => void;
  readonly onNotice: (method: string, params: JsonObject) => void;
}

const rpcOver = (
  child: ChildProcessWithoutNullStreams,
  handlers: RpcHandlers
): Rpc => {
  const waiting = new Map<
    number,
    {
      readonly resolve: (value: JsonObject) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  let next = 0;

  const send = (message: JsonObject): void => {
    if (child.stdin.writable) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  };

  child.stdin.on("error", () => {
    waiting.clear();
  });
  child.once("exit", () => {
    for (const { reject } of waiting.values()) {
      reject(new Error("Codex exited"));
    }

    waiting.clear();
  });

  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = parse(line);

    if (message === null) {
      return;
    }

    const method = textOf(message.method);

    if (method !== null) {
      if (message.id === undefined) {
        handlers.onNotice(method, objectOf(message.params));
      } else {
        handlers.onRequest(message.id, method, objectOf(message.params));
      }

      return;
    }

    const answered = waiting.get(countOf(message.id));

    waiting.delete(countOf(message.id));

    if (message.error === undefined) {
      answered?.resolve(objectOf(message.result));
    } else {
      answered?.reject(
        new Error(textOf(objectOf(message.error).message) ?? "Codex refused")
      );
    }
  });

  return {
    request: async (method, params) => {
      next += 1;

      const id = next;
      const { promise, resolve, reject } = Promise.withResolvers<JsonObject>();
      const limit = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`Codex did not answer ${method}`));
      }, REPLY_LIMIT_MS);

      waiting.set(id, { resolve, reject });
      send({ id, method, params });

      try {
        return await promise;
      } finally {
        clearTimeout(limit);
      }
    },
    reply: (id, result) => {
      send({ id, result });
    },
    refuse: (id, message) => {
      send({ id, error: { code: -32_601, message } });
    },
    notify: (method) => {
      send({ method });
    },
  };
};

const KNOWN_KINDS = new Set(["add", "delete", "update"]);

const CHANGE_FIELDS = new Set(["path", "kind", "diff"]);

const KIND_FIELDS = new Set(["type", "move_path"]);

const UNKNOWN_KIND = "unknown";

const onlyHas = (value: JsonObject, known: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => known.has(key));

const destinationOf = (moved: Json | undefined): string | null =>
  moved === undefined || moved === null ? null : (textOf(moved) ?? "");

const changeOf = (value: Json): Change => {
  const change = objectOf(value);
  const kind = objectOf(change.kind);
  const type = textOf(kind.type) ?? "";
  const known =
    KNOWN_KINDS.has(type) &&
    onlyHas(change, CHANGE_FIELDS) &&
    onlyHas(kind, KIND_FIELDS);

  return {
    path: textOf(change.path) ?? "",
    kind: known ? type : UNKNOWN_KIND,
    diff: textOf(change.diff) ?? "",
    to: destinationOf(kind.move_path),
  };
};

type Found =
  | { readonly is: "there" | "missing" | "unclear" }
  | { readonly is: "link"; readonly to: string };

const lookAt = (target: string): Found => {
  try {
    return fs.lstatSync(target).isSymbolicLink()
      ? { is: "link", to: fs.readlinkSync(target) }
      : { is: "there" };
  } catch (error) {
    return { is: errorCode(error) === "ENOENT" ? "missing" : "unclear" };
  }
};

const namesIn = (target: string): ReadonlyArray<string> =>
  target.split(path.sep).filter((name) => name !== "" && name !== ".");

interface Route {
  readonly at: string;
  readonly passed: ReadonlyArray<string>;
}

const routeTo = (target: string): Route | null => {
  const rest = [...namesIn(target)];
  const passed: Array<string> = [];
  let at: string = path.sep;
  let links = 0;
  let missing = false;

  while (rest.length > 0) {
    const name = rest.shift() ?? "";

    if (name === "..") {
      if (missing) {
        return null;
      }

      at = path.dirname(at);
      continue;
    }

    const next = path.join(at, name);
    const found: Found = missing ? { is: "missing" } : lookAt(next);

    passed.push(next);

    if (found.is === "unclear") {
      return null;
    }

    if (found.is !== "link") {
      missing = found.is === "missing";
      at = next;
      continue;
    }

    links += 1;

    if (links > LINK_LIMIT) {
      return null;
    }

    rest.unshift(...namesIn(found.to));
    at = path.isAbsolute(found.to) ? path.sep : at;
  }

  return { at, passed };
};

const plainName = (name: string): string =>
  name
    .normalize("NFKC")
    .replaceAll(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toLowerCase();

const namesUnder = (
  parent: string,
  target: string
): ReadonlyArray<string> | null => {
  const names = path.relative(parent, target).split(path.sep);

  return names[0] === ".." ? null : names;
};

const spelledWithin = (holder: string, target: string): boolean => {
  const names = namesIn(target).map(plainName);

  return namesIn(holder)
    .map(plainName)
    .every((name, index) => names[index] === name);
};

const fileIdOf = (target: string): string | null => {
  try {
    const { dev, ino } = fs.statSync(target, { bigint: true });

    return `${dev}:${ino}`;
  } catch {
    return null;
  }
};

const upFrom = (target: string): ReadonlyArray<string> => {
  const parent = path.dirname(target);

  return parent === target ? [target] : [target, ...upFrom(parent)];
};

const isWithin = (holder: string, target: string): boolean => {
  const identity = fileIdOf(holder);

  return (
    spelledWithin(holder, target) ||
    (identity !== null &&
      upFrom(target).some((one) => fileIdOf(one) === identity))
  );
};

const HELD_NAMES = [
  { name: ".git", why: "git" },
  { name: ".codex", why: "codex" },
] as const;

const heldBy = (root: string, { at, passed }: Route): Concern["why"] | null => {
  const names = new Set(
    passed.flatMap((one) => namesUnder(root, one) ?? []).map(plainName)
  );
  const held = HELD_NAMES.find(({ name }) => {
    const real = routeTo(path.join(root, name));

    return names.has(name) || (real !== null && isWithin(real.at, at));
  });

  return held?.why ?? null;
};

const givenAs = (folder: string, target: string): string =>
  path.isAbsolute(target) ? target : `${folder}/${target}`;

const concernAbout = (folder: string, target: string): Concern | null => {
  if (target === "") {
    return { path: target, at: null, why: "unclear" };
  }

  const root = fs.realpathSync(folder);
  const given = givenAs(folder, target);

  for (const reading of [given, path.normalize(given)]) {
    const route = routeTo(reading);

    if (route === null) {
      return { path: target, at: null, why: "unclear" };
    }

    const { at } = route;

    if (at === root || namesUnder(root, at) === null) {
      return { path: target, at, why: "outside" };
    }

    const why = heldBy(root, route);

    if (why !== null) {
      return { path: target, at, why };
    }
  }

  return null;
};

const concernsOf = (
  folder: string,
  { path: from, to, kind }: Change
): ReadonlyArray<Concern> => {
  const unknown: ReadonlyArray<Concern> =
    kind === UNKNOWN_KIND ? [{ path: from, at: null, why: "unclear" }] : [];

  return [
    ...unknown,
    ...[from, ...(to === null ? [] : [to])].flatMap((target) => {
      const concern = concernAbout(folder, target);

      return concern === null ? [] : [concern];
    }),
  ];
};

const replacedBy = (
  folder: string,
  { path: from, to, kind }: Change
): ReadonlyArray<string> => {
  const target = to ?? (kind === "add" ? from : null);

  return target !== null &&
    lookAt(path.resolve(folder, target)).is !== "missing"
    ? [target]
    : [];
};

const judged = (
  folder: string,
  changes: ReadonlyArray<Change>
): Pick<Proposal, "concerns" | "replaces" | "leads"> => ({
  concerns: changes.flatMap((change) => concernsOf(folder, change)),
  replaces: changes.flatMap((change) => replacedBy(folder, change)),
  leads: changes.flatMap(({ path: from, to }) =>
    [from, ...(to === null ? [] : [to])].flatMap((target) => {
      const given = givenAs(folder, target);

      return [given, path.normalize(given)].map(
        (reading) => routeTo(reading)?.at ?? null
      );
    })
  ),
});

const proposalOf = (folder: string, listed: Json | undefined): Proposal => {
  const given = listOf(listed);
  const all = given.map(changeOf);
  let room = PROPOSAL_LIMIT;

  const changes = all.map((change) => {
    const kept = { ...change, diff: cut(change.diff, Math.max(0, room)) };

    room -= change.diff.length;

    return kept;
  });

  return {
    changes,
    stamp: digest(JSON.stringify(given)),
    whole: room >= 0,
    ...judged(folder, all),
  };
};

const plainOf = (proposal: Proposal) => ({
  changes: proposal.changes.map((change) => ({ ...change })),
  concerns: proposal.concerns.map((concern) => ({ ...concern })),
});

const failureOf = (error: JsonObject): Ended["failure"] => {
  const info = error.codexErrorInfo;
  const name = isObject(info) ? (Object.keys(info)[0] ?? "") : textOf(info);

  if (name?.endsWith("LimitExceeded") === true) {
    return "usage_limit";
  }

  return /connection|disconnected|attempts/iu.test(name ?? "")
    ? "transport_error"
    : "provider_error";
};

interface Asked {
  readonly id: Json;
  readonly ask: string;
  readonly unchanged: () => boolean;
}

const askOfCommand = (params: JsonObject): JsonObject => {
  const network = objectOf(params.networkApprovalContext);
  const command = textOf(params.command) ?? "";

  return {
    kind: "command",
    item: textOf(params.itemId),
    command: cut(command, TEXT_LIMIT),
    whole: command.length <= TEXT_LIMIT,
    cwd: textOf(params.cwd),
    reason: textOf(params.reason),
    host: textOf(network.host),
    input: params.kind === "writeStdin",
  };
};

const itemStarted = (item: JsonObject): JsonObject | null =>
  item.type === "commandExecution"
    ? {
        type: "command",
        id: textOf(item.id) ?? "",
        command: cut(textOf(item.command) ?? "", TEXT_LIMIT),
        cwd: textOf(item.cwd),
      }
    : null;

const usedTool = (item: JsonObject): JsonObject => {
  const query = textOf(item.query);

  return {
    type: "notice",
    text: `The agent used ${textOf(item.type) ?? "a tool"}${query === null ? "" : `: ${cut(query, 500)}`}.`,
  };
};

const itemCompleted = (item: JsonObject): JsonObject | null => {
  const id = textOf(item.id) ?? "";

  switch (textOf(item.type) ?? "") {
    case "agentMessage": {
      const text = textOf(item.text) ?? "";

      return text.trim() === ""
        ? null
        : { type: "message", id, text: cut(text, TEXT_LIMIT) };
    }
    case "commandExecution": {
      return {
        type: "output",
        id,
        text: cutMiddle(textOf(item.aggregatedOutput) ?? ""),
        exitCode: typeof item.exitCode === "number" ? item.exitCode : null,
        status: textOf(item.status) ?? "unknown",
      };
    }
    case "userMessage":
    case "reasoning":
    case "hookPrompt": {
      return null;
    }
    default: {
      return usedTool(item);
    }
  }
};

const superviseAgent = async (
  files: RunFiles,
  spec: Spec,
  journal: Journal,
  tracker: Tracker
): Promise<Ended | null> => {
  const environment = environmentFor(files.id);
  const args = [
    ...switchedOff,
    ...mcpSwitches(spec, environment),
    "-c",
    "notify=[]",
    "app-server",
  ];

  if (isRefused(files)) {
    return null;
  }

  const child = spawn(spec.agent, args, {
    cwd: spec.folder,
    detached: true,
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = Promise.withResolvers<string>();
  const turn = Promise.withResolvers<JsonObject>();
  const asked = new Map<string, Asked>();
  const proposals = new Map<string, Proposal>();
  const shown = new Map<string, string>();
  let asks = 0;
  let stderr = "";
  let thread = "";
  let turnId = "";

  child.stderr.on("data", (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString("utf-8")}`.slice(-2000);
  });
  child.once("error", (error) => {
    exited.resolve(errorText(error));
  });
  child.once("exit", (code, name) => {
    exited.resolve(
      code === null
        ? `Codex was killed by ${String(name)}`
        : `Codex exited with code ${String(code)}${stderr.trim() === "" ? "" : `: ${cut(stderr.trim(), 800)}`}`
    );
  });

  if (child.pid !== undefined) {
    tracker.follow(child.pid);
  }

  const ask = (
    id: Json,
    what: JsonObject,
    unchanged: () => boolean = () => true
  ): void => {
    asks += 1;

    const name = String(asks);

    asked.set(name, { id, ask: name, unchanged });
    journal.write({ type: "ask", ask: name, ...what });
  };

  const propose = (item: string, listed: Json | undefined): Proposal => {
    const proposal = proposalOf(spec.folder, listed);

    proposals.set(item, proposal);

    return proposal;
  };

  const askOfEdit = (id: Json, params: JsonObject): void => {
    const item = textOf(params.itemId) ?? "";
    const held = proposals.get(item) ?? proposalOf(spec.folder, []);
    const judgement = judged(spec.folder, held.changes);
    const proposal = { ...held, ...judgement };
    const { changes, concerns } = plainOf(proposal);
    const before = shown.get(item);

    if (before !== undefined && before !== proposal.stamp) {
      journal.write({
        type: "notice",
        text: "The agent changed an edit after it was shown here, so the edit was declined.",
      });
      rpc.reply(id, { decision: "decline" });

      return;
    }

    if (before === undefined && changes.length > 0) {
      shown.set(item, proposal.stamp);
      journal.write({ type: "change", id: item, changes });
    }

    ask(
      id,
      {
        kind: "edit",
        item,
        changes,
        concerns,
        replaces: proposal.replaces,
        whole: proposal.whole,
        reason: textOf(params.reason),
        root: textOf(params.grantRoot),
      },
      () => {
        const now = proposals.get(item) ?? held;

        return (
          now.stamp === held.stamp &&
          JSON.stringify(judged(spec.folder, now.changes)) ===
            JSON.stringify(judgement)
        );
      }
    );
  };

  const recordEdit = (item: JsonObject): void => {
    const id = textOf(item.id) ?? "";
    const told = proposals.get(id);
    const done = proposalOf(spec.folder, item.changes);
    const { changes, concerns } = plainOf(
      told !== undefined &&
        (done.changes.length === 0 || done.stamp === told.stamp)
        ? told
        : done
    );

    journal.write({
      type: "edit",
      id,
      changes,
      concerns,
      status: textOf(item.status) ?? "unknown",
    });
  };

  const record = (event: JsonObject | null): void => {
    if (event !== null) {
      journal.write(event);
    }
  };

  const rpc = rpcOver(child, {
    onNotice: (method, params) => {
      const ours = params.threadId === undefined || params.threadId === thread;

      if (!ours) {
        return;
      }

      switch (method) {
        case "item/started": {
          const item = objectOf(params.item);

          if (item.type === "fileChange") {
            propose(textOf(item.id) ?? "", item.changes);
          }

          record(itemStarted(item));

          return;
        }
        case "item/fileChange/patchUpdated": {
          propose(textOf(params.itemId) ?? "", params.changes);

          return;
        }
        case "item/completed": {
          const item = objectOf(params.item);

          if (item.type === "fileChange") {
            recordEdit(item);
          } else {
            record(itemCompleted(item));
          }

          return;
        }
        case "thread/tokenUsage/updated": {
          const total = objectOf(objectOf(params.tokenUsage).total);

          journal.write({
            type: "usage",
            session: {
              input: countOf(total.inputTokens),
              cached: countOf(total.cachedInputTokens),
              output: countOf(total.outputTokens),
              total: countOf(total.totalTokens),
            },
          });

          return;
        }
        case "serverRequest/resolved": {
          for (const [name, waiting] of asked) {
            if (waiting.id === params.requestId) {
              asked.delete(name);
              journal.write({ type: "withdrawn", ask: name });
            }
          }

          return;
        }
        case "turn/completed": {
          turn.resolve(objectOf(params.turn));
          break;
        }
        default: {
          break;
        }
      }
    },
    onRequest: (id, method, params) => {
      switch (method) {
        case "item/commandExecution/requestApproval": {
          ask(id, askOfCommand(params));

          return;
        }
        case "item/fileChange/requestApproval": {
          askOfEdit(id, params);

          return;
        }
        case "item/permissions/requestApproval": {
          journal.write({
            type: "notice",
            text: "The agent asked for wider permissions than its run has. A hand never grants them, so it was refused.",
          });
          rpc.reply(id, { permissions: {}, scope: "turn" });

          return;
        }
        case "mcpServer/elicitation/request": {
          rpc.reply(id, { action: "decline", content: null });

          return;
        }
        default: {
          rpc.refuse(id, "This controller does not take that request.");
        }
      }
    },
  });

  const begin = async (): Promise<void> => {
    await rpc.request("initialize", {
      clientInfo: { name: "cairn", title: "Cairn", version: "1" },
      capabilities: { experimentalApi: false },
    });
    rpc.notify("initialized");

    const read = await rpc.request("config/read", {
      cwd: spec.folder,
      includeLayers: false,
    });
    const opening = {
      cwd: spec.folder,
      config: {
        projects: trustFor(objectOf(read.config), spec.folder, environment),
      },
      approvalPolicy: spec.policy,
      approvalsReviewer: "user",
      sandbox: "workspace-write",
    };
    const opened =
      spec.session === null
        ? await rpc.request("thread/start", opening)
        : await rpc.request("thread/resume", {
            ...opening,
            threadId: spec.session,
            excludeTurns: true,
          });

    thread = textOf(objectOf(opened.thread).id) ?? "";

    if (thread === "") {
      throw new Error("Codex opened no session");
    }

    const started = await rpc.request("turn/start", {
      threadId: thread,
      input: [{ type: "text", text: spec.text, text_elements: [] }],
      approvalPolicy: spec.policy,
      approvalsReviewer: "user",
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    });

    journal.write({
      type: "session",
      session: thread,
      model: textOf(opened.model),
    });

    turnId = textOf(objectOf(started.turn).id) ?? "";
  };

  const finishedTurn = (ended: JsonObject): Ended => {
    const error = objectOf(ended.error);

    if (ended.status === "completed") {
      return {
        outcome: "completed",
        failure: null,
        detail: "The agent ended its turn.",
        began: true,
      };
    }

    return {
      outcome: "failed",
      failure: failureOf(error),
      detail:
        textOf(error.message) ??
        `The agent's turn ended ${textOf(ended.status) ?? "without a status"}.`,
      began: true,
    };
  };

  const state: { done: Ended | null; stoppingSince: number | null } = {
    done: null,
    stoppingSince: null,
  };

  const settle = (ended: Ended): void => {
    state.done ??= ended;
  };

  const watchBeginning = async (): Promise<void> => {
    try {
      await begin();
      settle(finishedTurn(await turn.promise));
    } catch (error) {
      settle({
        outcome: "failed",
        failure: "provider_error",
        detail: cut(errorText(error), 1000),
        began: true,
      });
    }
  };

  const watchExit = async (): Promise<void> => {
    const why = await exited.promise;

    await delay(SUPERVISE_TICK_MS);
    settle({
      outcome: "failed",
      failure: "provider_error",
      detail: `${why}.`,
      began: true,
    });
  };

  void watchBeginning();
  void watchExit();

  let read = 0;
  let looked = -1000;

  const interrupt = async (): Promise<void> => {
    if (turnId === "") {
      return;
    }

    try {
      await rpc.request("turn/interrupt", { threadId: thread, turnId });
    } catch (error) {
      console.error(errorText(error));
    }
  };

  const obey = (line: JsonObject): void => {
    if (line.type === "stop" && state.stoppingSince === null) {
      state.stoppingSince = performance.now();
      journal.write({ type: "stopping" });
      void interrupt();

      return;
    }

    const waiting = asked.get(textOf(line.ask) ?? "");

    if (
      line.type === "answer" &&
      state.stoppingSince === null &&
      waiting !== undefined &&
      typeof line.accept === "boolean"
    ) {
      const accepted = line.accept && waiting.unchanged();

      asked.delete(waiting.ask);

      if (line.accept && !accepted) {
        journal.write({
          type: "notice",
          text: "What this edit touches is no longer what was shown when it was accepted, so it was declined.",
        });
      }

      journal.write({ type: "answered", ask: waiting.ask, accepted });
      rpc.reply(waiting.id, { decision: accepted ? "accept" : "decline" });
    }
  };

  const stopDue = (): boolean =>
    state.stoppingSince !== null &&
    performance.now() - state.stoppingSince > INTERRUPT_GRACE_MS;

  while (state.done === null && !stopDue()) {
    if (!journal.intact() || isRefused(files)) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      await tracker.endAll(END_LIMIT_MS);

      return null;
    }

    const lines = (readIfThere(files.control) ?? "").split("\n").slice(0, -1);

    for (const line of lines.slice(read)) {
      obey(parse(line) ?? {});
    }

    read = lines.length;

    if (performance.now() - looked > 1000) {
      looked = performance.now();
      tracker.look();
    }

    // oxlint-disable-next-line eslint/no-await-in-loop
    await delay(SUPERVISE_TICK_MS);
  }

  child.stdin.end();

  return state.stoppingSince === null
    ? state.done
    : { outcome: "stopped", failure: null, detail: "", began: true };
};

const endingText = (
  ended: Ended,
  processes: { readonly ended: number; readonly left: number }
): Ended => {
  if (processes.left > 0) {
    return {
      ...ended,
      outcome: "unknown",
      failure: "unknown",
      detail:
        `${ended.detail} ${String(processes.left)} known ${processes.left === 1 ? "process" : "processes"} of this run would not end, so it may still be acting.`.trim(),
    };
  }

  return ended.outcome === "stopped"
    ? {
        ...ended,
        detail:
          "The hand stopped the agent. No known process of this run remains.",
      }
    : ended;
};

const specOf = (line: JsonObject): Spec | null => {
  const [thread, run, agent, folder, text] = [
    line.thread,
    line.run,
    line.agent,
    line.folder,
    line.text,
  ].map(textOf);
  const { policy } = line;

  return typeof thread === "string" &&
    typeof run === "string" &&
    typeof agent === "string" &&
    typeof folder === "string" &&
    typeof text === "string" &&
    (policy === "untrusted" || policy === "on-request")
    ? {
        thread,
        run,
        agent,
        folder,
        text,
        session: textOf(line.session),
        policy,
      }
    : null;
};

const threadOfRun = (home: string, run: string): string | null =>
  specOf(parse(readIfThere(runFilesOf(home, run).spec) ?? "") ?? {})?.thread ??
  null;

const folderHolder = (
  home: string,
  folder: string,
  claim: Claim
): { readonly thread: string | null } | null => {
  const claims = path.join(home, "folders", digest(fs.realpathSync(folder)));
  const held = claimsIn(claims).at(-1);

  if (
    held !== undefined &&
    held.claim !== null &&
    isAlive(held.claim, processesNow())
  ) {
    return { thread: threadOfRun(home, held.claim.run) };
  }

  return claimAt(claims, held === undefined ? 0 : held.at + 1, claim)
    ? null
    : { thread: null };
};

const endRecorded = async (files: RunFiles) => {
  const ended = await trackerOf(files, linesIn(files.processes)).endAll(
    END_LIMIT_MS
  );

  return ended;
};

const recover = async (home: string, id: string): Promise<void> => {
  const files = runFilesOf(home, id);
  const held = claimsIn(files.owners).at(-1);
  const now = processesNow();

  const claim = held?.claim ?? null;

  if (claim !== null && isAlive(claim, now)) {
    return;
  }

  if (hasEnded(journalLines(files))) {
    return;
  }

  const at = held === undefined ? 0 : held.at + 1;
  const untouched =
    !fs.existsSync(files.journal) && !fs.existsSync(files.processes);

  if (!claimAt(files.owners, at, ownClaim(id, true))) {
    return;
  }

  if (at === 0 && untouched) {
    openJournal(files).write({
      type: "ended",
      outcome: "failed",
      failure: "provider_error",
      detail:
        "The hand took this run but never started the agent. Nothing was run.",
      began: false,
      processes: { ended: 0, left: 0 },
      changes: { known: false, reason: "the agent never started" },
    });

    return;
  }

  const began = journalLines(files).some(
    (line) => objectOf(line.event).type === "began"
  );
  const processes = await endRecorded(files);

  openJournal(files).write({
    type: "ended",
    ...endingText(
      {
        outcome: "unknown",
        failure: "unknown",
        detail: `The program that ran the agent on this hand is gone${began ? "" : ", and so is its record of the start"}, so how far the work got is unknown.${processes.left === 0 ? " No known process of this run remains." : ""}`,
        began: true,
      },
      processes
    ),
    processes,
    changes: { known: false, reason: "the run was lost" },
  });
};

const clearFolder = async (home: string, folder: string): Promise<number> => {
  const claims = path.join(home, "folders", digest(fs.realpathSync(folder)));
  const held = claimsIn(claims).at(-1)?.claim ?? null;

  if (held === null || isAlive(held, processesNow())) {
    return 0;
  }

  const files = runFilesOf(home, held.run);

  if (fs.existsSync(files.folder)) {
    await recover(home, held.run);
  }

  const { left } = await endRecorded(files);

  return left;
};

interface NotToStart {
  readonly detail: string;
  readonly holder: string | null;
}

const notToStart = (detail: string): NotToStart => ({ detail, holder: null });

const reasonNotToStart = async (
  home: string,
  spec: Spec,
  claim: Claim
): Promise<NotToStart | null> => {
  if (!path.isAbsolute(spec.folder) || !fs.existsSync(spec.folder)) {
    return notToStart(`The folder ${spec.folder} does not exist on this hand.`);
  }

  if (!fs.statSync(spec.folder).isDirectory()) {
    return notToStart(`${spec.folder} on this hand is not a folder.`);
  }

  const rules = commandRules(fs.realpathSync(spec.folder));

  if (rules.length > 0) {
    return notToStart(
      `Codex on this hand has its own command rules, which can allow commands without asking, in ${rules.join(", ")}. Move them away first.`
    );
  }

  if ((await clearFolder(home, spec.folder)) > 0) {
    return notToStart(
      `Processes of an earlier run in ${spec.folder} on this hand would not end.`
    );
  }

  const holder = folderHolder(home, spec.folder, claim);

  return holder === null
    ? null
    : {
        detail: `Another run is working in ${spec.folder} on this machine, and a hand runs one at a time in a folder.`,
        holder: holder.thread,
      };
};

const supervise = async (home: string, id: string): Promise<void> => {
  const files = runFilesOf(home, id);
  const claim = ownClaim(id, false);

  if (!claimAt(files.owners, 0, claim)) {
    return;
  }

  const journal = openJournal(files);
  const spec = specOf(parse(readIfThere(files.spec) ?? "") ?? {});
  const refusal =
    spec === null
      ? notToStart("The hand could not read what it was asked to run.")
      : await reasonNotToStart(home, spec, claim);

  if (isRefused(files)) {
    return;
  }

  if (spec === null || refusal !== null) {
    journal.write({
      type: "ended",
      outcome: "failed",
      failure: "provider_error",
      detail: `${refusal?.detail ?? ""} Nothing was run.`,
      holder: refusal?.holder ?? null,
      began: false,
      processes: { ended: 0, left: 0 },
      changes: { known: false, reason: "nothing was run" },
    });

    return;
  }

  const before = snapshotOf(files, spec.folder);
  const tracker = trackerOf(files, []);

  journal.write({ type: "began", folder: fs.realpathSync(spec.folder) });

  const ended = await superviseAgent(files, spec, journal, tracker).catch(
    (error: unknown): Ended => ({
      outcome: "failed",
      failure: "provider_error",
      detail: cut(errorText(error), 1000),
      began: true,
    })
  );

  if (ended === null) {
    return;
  }

  const processes = await tracker.endAll(END_LIMIT_MS);

  journal.write({
    type: "ended",
    ...endingText(ended, processes),
    processes,
    changes: changesSince(files, spec.folder, before),
  });
  fs.rmSync(path.join(files.folder, "index"), { force: true });
  fs.rmSync(path.join(files.folder, "objects"), {
    recursive: true,
    force: true,
  });
};

const say = (line: JsonObject): void => {
  process.stdout.write(`${JSON.stringify(line)}\n`);
};

const launch = (home: string, spec: Spec): string => {
  const id = runIdOf(spec.thread, spec.run);
  const files = runFilesOf(home, id);

  fs.mkdirSync(path.join(home, "runs"), { recursive: true, mode: 0o700 });

  try {
    fs.mkdirSync(files.folder, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      return id;
    }

    throw error;
  }

  writeDurably(files.spec, JSON.stringify(spec), "wx");

  const log = fs.openSync(path.join(files.folder, "supervisor.log"), "a");

  spawn(process.execPath, [import.meta.filename, "supervise", home, id], {
    cwd: home,
    detached: true,
    stdio: ["ignore", log, log],
  }).unref();
  fs.closeSync(log);

  return id;
};

const isWorkedOn = (home: string, id: string): boolean => {
  const folders = path.join(home, "folders");
  const places = fs.existsSync(folders)
    ? fs.readdirSync(folders).map((name) => path.join(folders, name))
    : [];
  const now = processesNow();

  return [runFilesOf(home, id).owners, ...places]
    .flatMap((place) => claimsIn(place))
    .some(
      ({ claim }) =>
        claim !== null &&
        claim.run === id &&
        !claim.recovers &&
        isAlive(claim, now)
    );
};

const giveUp = async (home: string, id: string): Promise<boolean> => {
  const files = runFilesOf(home, id);
  const beat = setInterval(() => {
    say({ type: "alive" });
  }, ALIVE_EVERY_MS);

  try {
    refuseRun(files);

    const started = performance.now();

    while (
      isWorkedOn(home, id) &&
      performance.now() - started < END_LIMIT_MS + ALIVE_EVERY_MS
    ) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      await delay(SUPERVISE_TICK_MS);
    }

    const { left } = await endRecorded(files);

    return left === 0 && !isWorkedOn(home, id);
  } finally {
    clearInterval(beat);
  }
};

const unreadIn = (
  lines: ReadonlyArray<JsonObject>,
  cursor: number
): ReadonlyArray<JsonObject> | null => {
  const unread: Array<JsonObject> = [];

  if (highestIn(lines) < cursor) {
    return null;
  }

  for (const line of lines) {
    const seq = countOf(line.seq);

    if (seq > cursor + unread.length + 1) {
      return null;
    }

    if (seq === cursor + unread.length + 1) {
      unread.push(line);
    }
  }

  return unread;
};

const follow = async (
  home: string,
  id: string,
  from: number
): Promise<void> => {
  const files = runFilesOf(home, id);
  const arrived = performance.now();
  let cursor = from;
  let told = -ALIVE_EVERY_MS;
  let checked = -1000;

  for (;;) {
    const lines = journalLines(files);
    const unread =
      !fs.existsSync(files.folder) || isRefused(files)
        ? null
        : unreadIn(lines, cursor);

    if (unread === null || (hasEnded(lines) && !hasEnded(unread))) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      say({ type: "absent", clear: await giveUp(home, id) });

      return;
    }

    for (const line of unread) {
      say({ ...line, type: "event" });
      cursor = countOf(line.seq);
    }

    if (hasEnded(lines)) {
      say({ type: "over" });

      return;
    }

    if (performance.now() - told > ALIVE_EVERY_MS) {
      told = performance.now();
      say({ type: "alive" });
    }

    if (performance.now() - checked > 1000) {
      checked = performance.now();

      if (
        claimsIn(files.owners).length > 0 ||
        performance.now() - arrived > CLAIM_GRACE_MS
      ) {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await recover(home, id);
      }
    }

    // oxlint-disable-next-line eslint/no-await-in-loop
    await delay(SERVE_TICK_MS);
  }
};

const serve = (home: string): void => {
  const opened = { ticks: performance.now(), clock: clockNow() };
  let followed: string | null = null;

  const isLate = (): boolean =>
    performance.now() - opened.ticks > START_WINDOW_MS ||
    Math.abs(clockNow() - opened.clock) > START_WINDOW_MS;

  const begin = (spec: Spec): string => {
    const id = runIdOf(spec.thread, spec.run);
    const files = runFilesOf(home, id);

    if (isLate() && !fs.existsSync(files.folder)) {
      refuseRun(files);
    }

    return isRefused(files) ? id : launch(home, spec);
  };

  const control = (line: JsonObject): void => {
    const files = followed === null ? null : runFilesOf(home, followed);

    if (files !== null && fs.existsSync(files.folder)) {
      writeDurably(files.control, `${JSON.stringify(line)}\n`, "a");
    }
  };

  const watch = async (id: string, cursor: number): Promise<void> => {
    followed = id;

    try {
      await follow(home, id, cursor);
    } catch (error) {
      say({ type: "broken", message: errorText(error) });
      process.exit(1);
    }
  };

  say({ type: "hello", protocol: PROTOCOL, platform: process.platform });
  process.stdout.on("error", () => {
    process.exit(0);
  });
  readline
    .createInterface({ input: process.stdin })
    .on("line", (text) => {
      const line = parse(text) ?? {};
      const [thread, run] = [textOf(line.thread), textOf(line.run)];

      switch (textOf(line.type) ?? "") {
        case "start": {
          const spec = specOf(line);

          if (spec !== null && followed === null) {
            void watch(begin(spec), 0);
          }

          return;
        }
        case "attach": {
          if (thread !== null && run !== null && followed === null) {
            void watch(runIdOf(thread, run), countOf(line.cursor));
          }

          return;
        }
        case "answer":
        case "stop": {
          control(line);
          break;
        }
        default: {
          break;
        }
      }
    })
    .on("close", () => {
      process.exit(0);
    });
};

const main = async (): Promise<void> => {
  const [command, folder = "", id = ""] = process.argv.slice(2);
  const home = path.resolve(folder);

  process.umask(0o077);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });

  if (command === "supervise") {
    await supervise(home, id);
    process.exit(0);
  }

  serve(home);
};

await main();
