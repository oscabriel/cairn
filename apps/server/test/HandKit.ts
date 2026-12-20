import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

import { Approval } from "@cairn/domain/aggregates/Approval";
import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { HANDS_SET_FOLDER_PATH } from "@cairn/domain/HandRequests";
import type { HandConfig } from "@cairn/domain/HandStatus";
import { BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { ApprovalId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { HandName, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { PermissionMode, ToolGateDecision } from "@cairn/domain/Types";
import { ThreadDetailView } from "@cairn/domain/views/ThreadDetailView";
import { HandLedger } from "@cairn/harness/hands/HandLedger";
import { HandLine, HandOrder } from "@cairn/harness/hands/HandWire";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { Duration, Effect, Layer, Option, Predicate, Schema } from "effect";

import type { HandConfigs } from "../src/config/BrainConfig.ts";
import { HandQuietLimit, SshProgram } from "../src/hand/HandLink.ts";
import { HandPatience } from "../src/hand/Hands.ts";
import type { HandPatienceLimits } from "../src/hand/Hands.ts";
import {
  answerEach,
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, Paired } from "./EndToEndKit.ts";
import { tempDir } from "./TestKit.ts";

export const HAND = HandName.make("mac");

const STUB = path.join(import.meta.dirname, "fixtures", "StubCodex.ts");

const HAND_PROGRAM = path.join(
  import.meta.dirname,
  "..",
  "src",
  "hand",
  "HandProgram.ts"
);

export const PROJECT = ProjectId.make("p-hand");

export const CAPTAIN = ThreadId.make("t-hand-captain");

const StubLine = Schema.Struct({
  pid: Schema.Finite,
  event: Schema.String,
  session: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.String),
  policy: Schema.optionalKey(Schema.String),
  config: Schema.optionalKey(Schema.Unknown),
  decision: Schema.optionalKey(Schema.String),
  child: Schema.optionalKey(Schema.Finite),
});

export type StubLine = typeof StubLine.Type;

const decodeStubLine = Schema.decodeUnknownSync(
  Schema.fromJsonString(StubLine)
);

const decodeClaim = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Finite }))
);

const decodeJournal = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      seq: Schema.Finite,
      event: Schema.Struct({
        type: Schema.String,
        outcome: Schema.optionalKey(Schema.String),
      }),
    })
  )
);

export interface Machine {
  readonly dir: string;
  readonly work: string;
  readonly home: string;
  readonly ssh: string;
  readonly runtime: string;
  readonly codex: string;
  readonly log: string;
  readonly links: string;
}

const script = (file: string, lines: ReadonlyArray<string>): string => {
  writeFileSync(file, `${["#!/bin/sh", ...lines].join("\n")}\n`);
  chmodSync(file, 0o755);

  return file;
};

const git = (cwd: string, ...args: ReadonlyArray<string>): void => {
  execFileSync("git", [...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  });
};

const makeMachine = (dir: string): Machine => {
  const work = path.join(dir, "work");
  const links = path.join(dir, "links");
  const log = path.join(dir, "stub.log");

  mkdirSync(work, { recursive: true });
  mkdirSync(links, { recursive: true });
  writeFileSync(log, "");
  writeFileSync(path.join(work, "README"), "hello\n");
  git(work, "init", "--quiet", "--initial-branch", "main");
  git(work, "add", "README");
  git(work, "commit", "--quiet", "-m", "first");

  return {
    dir,
    work,
    links,
    log,
    home: path.join(dir, "hand-home"),
    codex: script(path.join(dir, "codex"), [
      `export STUB_CODEX_LOG='${log}' CODEX_HOME='${path.join(dir, "codex-home")}'`,
      'if [ "$1" = "--version" ]; then echo "codex-cli 0.179.0"; exit 0; fi',
      'if [ "$1 $2" = "login status" ]; then',
      `  case "$(cat '${path.join(dir, "login")}' 2>/dev/null)" in`,
      '    signed_out) echo "WARNING: no config" >&2; echo "Not logged in" >&2; exit 1 ;;',
      '    garbled) echo "Hello there" >&2; exit 0 ;;',
      "    hanging) exec sleep 60 ;;",
      '    *) echo "Logged in using ChatGPT" >&2; exit 0 ;;',
      "  esac",
      "fi",
      `exec '${process.execPath}' '${STUB}' "$@"`,
    ]),
    runtime: script(path.join(dir, "runtime"), [
      `if [ -f '${path.join(dir, "unsure")}' ]; then`,
      `  echo '{"type":"hello","protocol":1,"platform":"linux"}'`,
      "  read -r order",
      `  echo '{"type":"absent","clear":false}'`,
      "  exec cat > /dev/null",
      "fi",
      `exec '${process.execPath}' "$@"`,
    ]),
    ssh: script(path.join(dir, "ssh"), [
      `if [ -f '${path.join(dir, "down")}' ]; then echo 'no route to host' >&2; exit 255; fi`,
      `if [ -f '${path.join(dir, "refusal")}' ]; then cat '${path.join(dir, "refusal")}' >&2; exit 255; fi`,
      "for last; do :; done",
      `if [ -f '${path.join(dir, "checks-only")}' ]; then case "$last" in *cairn-probe*) ;; *) echo 'no route to host' >&2; exit 255 ;; esac; fi`,
      `echo $$ > '${links}'/$$`,
      'exec /bin/sh -c "$last"',
    ]),
  };
};

const signal = (pid: number, name: NodeJS.Signals): void => {
  try {
    process.kill(pid, name);
  } catch (error) {
    if (!Predicate.hasProperty(error, "code") || error.code !== "ESRCH") {
      throw error;
    }
  }
};

export const isRunning = (pid: number): boolean => {
  const status = path.join("/proc", String(pid), "status");

  return (
    existsSync(status) && !/^State:\s+Z/mu.test(readFileSync(status, "utf-8"))
  );
};

const signalLinks = (machine: Machine, name: NodeJS.Signals): void => {
  for (const pid of readdirSync(machine.links)) {
    signal(Number(pid), name);
  }
};

export const dropLinks = (machine: Machine) =>
  Effect.sync(() => {
    signalLinks(machine, "SIGKILL");
  });

export const pauseLinks = (machine: Machine) =>
  Effect.sync(() => {
    signalLinks(machine, "SIGSTOP");
  });

export const wakeLinks = (machine: Machine) =>
  Effect.sync(() => {
    signalLinks(machine, "SIGCONT");
  });

export const goOffline = (machine: Machine) =>
  Effect.sync(() => {
    writeFileSync(path.join(machine.dir, "down"), "");
    signalLinks(machine, "SIGKILL");
  });

export const loseAfterCheck = (machine: Machine) =>
  Effect.sync(() => {
    writeFileSync(path.join(machine.dir, "checks-only"), "");
  });

export const comeBack = (machine: Machine) =>
  Effect.sync(() => {
    rmSync(path.join(machine.dir, "down"), { force: true });
    rmSync(path.join(machine.dir, "checks-only"), { force: true });
  });

export const sayOfLogin = (
  machine: Machine,
  answer: "signed_in" | "signed_out" | "garbled" | "hanging"
) =>
  Effect.sync(() => {
    writeFileSync(path.join(machine.dir, "login"), answer);
  });

export const refuseLinks = (machine: Machine, said: string) =>
  Effect.sync(() => {
    writeFileSync(path.join(machine.dir, "refusal"), `${said}\n`);
  });

export const acceptLinks = (machine: Machine) =>
  Effect.sync(() => {
    rmSync(path.join(machine.dir, "refusal"), { force: true });
  });

export const beUnsure = (machine: Machine, unsure: boolean) =>
  Effect.sync(() => {
    const file = path.join(machine.dir, "unsure");

    if (unsure) {
      writeFileSync(file, "");
    } else {
      rmSync(file);
    }
  });

export const trustByHand = (machine: Machine, folder: string, level: string) =>
  Effect.sync(() => {
    const home = path.join(machine.dir, "codex-home");

    mkdirSync(home, { recursive: true });
    writeFileSync(
      path.join(home, "stub-config.json"),
      JSON.stringify({ projects: { [folder]: { trust_level: level } } })
    );
  });

export const stubLines = (
  machine: Machine,
  event?: string
): ReadonlyArray<StubLine> =>
  readFileSync(machine.log, "utf-8")
    .split("\n")
    .slice(0, -1)
    .map((line) => decodeStubLine(line))
    .filter((line) => event === undefined || line.event === event);

const runsOf = (machine: Machine): string => path.join(machine.home, "runs");

export const runFolders = (machine: Machine): ReadonlyArray<string> =>
  existsSync(runsOf(machine))
    ? readdirSync(runsOf(machine)).map((id) => path.join(runsOf(machine), id))
    : [];

export const journalOf = (run: string) =>
  existsSync(path.join(run, "journal.jsonl"))
    ? readFileSync(path.join(run, "journal.jsonl"), "utf-8")
        .split("\n")
        .slice(0, -1)
        .map((line) => decodeJournal(line))
    : [];

export const repeatJournalLine = (run: string, seq: number): void => {
  const file = path.join(run, "journal.jsonl");
  const line = readFileSync(file, "utf-8").split("\n")[seq - 1] ?? "";

  appendFileSync(file, `${line}\n`);
};

const supervisorsOf = (machine: Machine): ReadonlyArray<number> =>
  runFolders(machine).flatMap((run) => {
    const owners = path.join(run, "owners");

    return existsSync(owners)
      ? readdirSync(owners)
          .filter((name) => !name.startsWith("."))
          .map(
            (name) =>
              decodeClaim(readFileSync(path.join(owners, name), "utf-8")).pid
          )
      : [];
  });

export const killHand = (machine: Machine) =>
  Effect.sync(() => {
    for (const pid of supervisorsOf(machine)) {
      if (isRunning(pid)) {
        signal(pid, "SIGKILL");
      }
    }
  });

export const loseJournals = (machine: Machine) =>
  Effect.sync(() => {
    renameSync(runsOf(machine), path.join(machine.dir, "moved-runs"));
  });

export type ToolArgs = Readonly<Record<string, Schema.Json>>;

export interface HandWorld {
  readonly machine: Machine;
  readonly dataDir: string;
  configured: HandConfigs;
  brain: Brain;
  device: Paired;
  readonly restart: Effect.Effect<void>;
}

const SHORT_PATIENCE: HandPatienceLimits = {
  unstarted: Duration.minutes(2),
  lost: Duration.minutes(2),
  retryBase: Duration.millis(50),
  retryCap: Duration.millis(400),
  leftoverRetry: Duration.millis(500),
  notice: Duration.seconds(30),
};

export interface WorldOptions {
  readonly mode?: PermissionMode;
  readonly patience?: Partial<HandPatienceLimits>;
  readonly quiet?: Duration.Duration;
  readonly hands?: "mac" | "none";
}

const ToolRequest = Schema.fromJsonString(
  Schema.Struct({ tool: Schema.String, args: Schema.JsonObject })
);

const decodeToolRequest = Schema.decodeUnknownOption(ToolRequest);

const obedient = (brain: Brain) =>
  answerEach(brain, (asked) =>
    Option.match(Option.flatMap(asked.lastUserText, decodeToolRequest), {
      onNone: () => textTurn("Noted."),
      onSome: ({ tool, args }) => toolTurn([[tool, args]]),
    })
  );

export const handConfigFor = (machine: Machine): HandConfig => ({
  host: "hand.invalid",
  runtime: machine.runtime,
  agent: machine.codex,
  home: machine.home,
});

export const threadState = (
  world: HandWorld,
  threadId: ThreadId
): Effect.Effect<Option.Option<ThreadRecord>> =>
  world.brain.access
    .run(
      Effect.gen(function* () {
        const threads = yield* Thread;

        return yield* threads.get(threadId);
      })
    )
    .pipe(
      Effect.map((state) =>
        state._tag === "Thread"
          ? Option.some<ThreadRecord>(state)
          : Option.none<ThreadRecord>()
      )
    );

export const threadWhen = (
  world: HandWorld,
  threadId: ThreadId,
  what: string,
  ready: (thread: ThreadRecord) => boolean
) =>
  eventually(what, threadState(world, threadId), Option.exists(ready)).pipe(
    Effect.map(Option.getOrThrow)
  );

export const handWorld = Effect.fnUntraced(function* (
  options: WorldOptions = {}
) {
  const dir = yield* tempDir("cairn-hand-");
  const machine = makeMachine(dir);
  const dataDir = path.join(dir, "brain");
  const root = path.join(dir, "project");
  const mode = options.mode ?? "full-access";

  mkdirSync(root, { recursive: true });

  const bootWith = (hands: HandConfigs) =>
    bootBrain({
      dataDir,
      patch: { hands: Option.some(hands) },
      around: Layer.mergeAll(
        Layer.succeed(SshProgram, machine.ssh),
        Layer.succeed(HandQuietLimit, options.quiet ?? Duration.seconds(20)),
        Layer.succeed(HandPatience, { ...SHORT_PATIENCE, ...options.patience })
      ),
    }).pipe(Effect.tap(obedient));
  const configured: HandConfigs =
    options.hands === "none" ? {} : { [HAND]: handConfigFor(machine) };
  const brain = yield* bootWith(configured);
  const device = yield* pairDevice(brain, "Phone");
  const world: HandWorld = {
    machine,
    dataDir,
    configured,
    brain,
    device,
    restart: Effect.gen(function* () {
      yield* world.brain.stop;
      world.brain = yield* Effect.orDie(bootWith(world.configured));
    }),
  };

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* world.brain.stop;
      yield* dropLinks(machine);
      yield* killHand(machine);
    })
  );
  yield* withApi(brain, device.token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: PROJECT,
        title: Title.make("Hands"),
        root,
        isScratch: false,
      });
      yield* api.LaunchProjectThread(
        {
          threadId: CAPTAIN,
          projectId: PROJECT,
          launch: {
            title: Option.none(),
            model: Option.some(FAUX_MODEL),
            workspace: {
              _tag: "ProjectCheckout",
              branch: Option.none(),
              path: Option.none(),
            },
            modeCeiling: mode,
            permissions: { mode, allow: [] },
            budget: NO_LIMIT_BUDGET,
          },
        },
        { consistency: "strong" }
      );
    })
  );
  yield* threadWhen(
    world,
    CAPTAIN,
    "the captain to launch",
    (thread) => thread.launched
  );

  return world;
});

export const textsOf = (
  world: HandWorld,
  threadId: ThreadId
): Effect.Effect<
  ReadonlyArray<{ readonly kind: string; readonly text: string }>
> =>
  world.brain.pi.readEntries(threadId).pipe(
    Effect.map((entries) =>
      entries.map((entry) => ({
        kind: entry.kind,
        text: [
          ...(Predicate.hasProperty(entry.data, "text") &&
          Predicate.isString(entry.data.text)
            ? [entry.data.text]
            : []),
          ...(entry.model ?? []).flatMap((message) => {
            if (message.role === "system") {
              return [];
            }

            return Predicate.isString(message.content)
              ? [message.content]
              : message.content.flatMap((part) => {
                  if (part.type === "text") {
                    return [part.text];
                  }

                  return part.type === "toolCall"
                    ? [`${part.name} ${JSON.stringify(part.arguments)}`]
                    : [];
                });
          }),
        ].join("\n"),
      }))
    ),
    Effect.orElseSucceed(() => [])
  );

export const toolResults = (world: HandWorld) =>
  Effect.map(textsOf(world, CAPTAIN), (entries) =>
    entries
      .filter(({ kind }) => kind === "pi.tool-result")
      .map(({ text }) => text)
  );

export const notesOf = (world: HandWorld) =>
  Effect.map(textsOf(world, CAPTAIN), (entries) =>
    entries
      .filter(({ kind }) => kind === NOTE_ENTRY_KIND)
      .map(({ text }) => text)
  );

export const noticesOf = (world: HandWorld, threadId: ThreadId) =>
  Effect.map(textsOf(world, threadId), (entries) =>
    entries
      .filter(({ kind }) => kind.includes("notice"))
      .map(({ text }) => text)
  );

export const handsPost = (
  world: HandWorld,
  route: string,
  body: ToolArgs,
  token: string = world.device.token
) => postJson(`${world.brain.server.baseUrl}${route}`, body, bearer(token));

export const machinesOf = (world: HandWorld) =>
  withApi(world.brain, world.device.token, (api) =>
    api.MachinesView.get(BRAIN_KEY)
  ).pipe(Effect.map((view) => Option.getOrThrow(Option.fromNullishOr(view))));

export const registerFolder = Effect.fnUntraced(function* (
  world: HandWorld,
  folder: string = world.machine.work
) {
  const reply = yield* handsPost(world, HANDS_SET_FOLDER_PATH, {
    name: HAND,
    projectId: PROJECT,
    folder,
  });

  if (reply.status !== 200) {
    return yield* Effect.die(
      new Error(`the folder was refused: ${JSON.stringify(reply.body)}`)
    );
  }

  return folder;
});

export const captainCalls = Effect.fnUntraced(function* (
  world: HandWorld,
  tool: string,
  args: ToolArgs
) {
  const before = yield* toolResults(world);

  yield* world.brain.pi.waitForIdle(CAPTAIN).pipe(Effect.orDie);
  yield* world.brain.pi
    .submitTurn({
      threadId: CAPTAIN,
      requestId: RequestId.make(`ask-${String(before.length)}-${tool}`),
      kind: "follow_up",
      inputKind: "user",
      text: Option.some(JSON.stringify({ tool, args })),
      attachments: [],
    })
    .pipe(Effect.orDie);

  const after = yield* eventually(
    `the result of ${tool}`,
    toolResults(world),
    (results) => results.length > before.length
  );

  return after.at(-1) ?? "";
});

export const childrenOf = (world: HandWorld) =>
  world.brain.access
    .run(
      Effect.gen(function* () {
        const details = yield* ThreadDetailView;

        return yield* details.get(Thread.ref(CAPTAIN));
      })
    )
    .pipe(
      Effect.map(
        Option.match({
          onNone: (): ReadonlyArray<ThreadId> => [],
          onSome: (detail) => detail.children.map(({ threadId }) => threadId),
        })
      )
    );

export const assign = Effect.fnUntraced(function* (
  world: HandWorld,
  task: ReadonlyArray<string>,
  args: ToolArgs = {}
) {
  const before = yield* childrenOf(world);
  const said = yield* captainCalls(world, "subagent_spawn", {
    title: "Work on the mac",
    task: task.join("\n"),
    hand: HAND,
    hand_folder: world.machine.work,
    ...args,
  });
  const children = yield* eventually(
    `the hand thread (${said})`,
    childrenOf(world),
    (found) => found.length > before.length
  );
  const child = children.find((threadId) => !before.includes(threadId));

  if (child === undefined) {
    return yield* Effect.die(new Error(`no child was started: ${said}`));
  }

  return child;
});

export const settled = (
  world: HandWorld,
  child: ThreadId,
  runId = "hand-run-1"
) =>
  threadWhen(
    world,
    child,
    `${runId} of ${child} to settle`,
    (thread) =>
      Option.contains(thread.run.runId, runId) &&
      thread.run.activity !== "working" &&
      thread.run.activity !== "preparing"
  );

export interface Waiting {
  readonly approvalId: ApprovalId;
  readonly approval: RequestedApproval;
}

export const pendingOf = (world: HandWorld, child: ThreadId) =>
  world.brain.access
    .run(
      Effect.gen(function* () {
        const details = yield* ThreadDetailView;

        return yield* details.get(Thread.ref(child));
      })
    )
    .pipe(
      Effect.map(
        Option.match({
          onNone: (): ReadonlyArray<Waiting> => [],
          onSome: (detail) =>
            detail.approvals.filter(
              ({ approval }) => approval.status === "pending"
            ),
        })
      )
    );

export const waitingFor = (
  world: HandWorld,
  child: ThreadId,
  holding: string
) =>
  eventually(
    `an approval holding ${holding}`,
    Effect.map(pendingOf(world, child), (pending) =>
      pending.find(
        ({ approval }) =>
          approval.payload._tag === "tool_gate" &&
          approval.payload.summary.includes(holding)
      )
    ),
    (found) => found !== undefined
  ).pipe(
    Effect.map((found) => Option.getOrThrow(Option.fromUndefinedOr(found)))
  );

export const answer = (
  world: HandWorld,
  child: ThreadId,
  waiting: Waiting,
  decision: ToolGateDecision
) =>
  withApi(world.brain, world.device.token, (api) =>
    api.AnswerToolApproval({
      approvalId: waiting.approvalId,
      threadId: child,
      decision,
      note: Option.none(),
      decider: Option.none(),
    })
  );

export const approvalNow = (world: HandWorld, approvalId: ApprovalId) =>
  world.brain.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;

      return yield* approvals.get(approvalId);
    })
  );

export const requestedOf = (world: HandWorld, child: ThreadId, tool: string) =>
  Effect.gen(function* () {
    const ledger = yield* ledgerOf(world);
    const { runs } = yield* ledger.threadOf(child);

    return runs
      .flatMap(({ asks }) => asks)
      .filter((ask) => ask.tool === tool && !ask.byMode).length;
  });

const decodeHandLine = Schema.decodeUnknownSync(
  Schema.fromJsonString(HandLine)
);

const encodeHandOrder = Schema.encodeSync(Schema.fromJsonString(HandOrder));

export const handMachine = Effect.gen(function* () {
  const machine = makeMachine(yield* tempDir("cairn-hand-"));

  yield* Effect.addFinalizer(() => killHand(machine));

  return machine;
});

export const serveHand = Effect.fnUntraced(function* (
  machine: Machine,
  environment: NodeJS.ProcessEnv = process.env
) {
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      spawn(process.execPath, [HAND_PROGRAM, "serve", machine.home], {
        env: environment,
        stdio: ["pipe", "pipe", "inherit"],
      })
    ),
    (running) =>
      Effect.sync(() => {
        running.kill("SIGKILL");
      })
  );
  const lines: Array<HandLine> = [];

  createInterface({ input: child.stdout }).on("line", (text) => {
    lines.push(decodeHandLine(text));
  });

  return {
    say: (order: HandOrder) =>
      Effect.sync(() => {
        child.stdin.write(`${encodeHandOrder(order)}\n`);
      }),
    until: (what: string, wanted: (line: HandLine) => boolean) =>
      eventually(
        what,
        Effect.sync(() => Option.fromUndefinedOr(lines.find(wanted))),
        Option.isSome
      ).pipe(Effect.map(Option.getOrThrow)),
    hangUp: Effect.sync(() => {
      child.kill("SIGKILL");
    }),
  };
});

export const ledgerOf = (world: HandWorld) =>
  Layer.build(
    HandLedger.layer.pipe(
      Layer.provide(Layer.succeed(PiHarness, world.brain.pi))
    )
  ).pipe(Effect.flatMap((context) => Effect.provide(HandLedger, context)));
