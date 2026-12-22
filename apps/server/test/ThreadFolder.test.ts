import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Project } from "@cairn/domain/aggregates/Project";
import {
  MarkLaunched,
  RecordRunState,
  RequestLaunch,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { BRAIN_KEY, ProjectId, RunId, ThreadId } from "@cairn/domain/Ids";
import {
  CheckpointPort,
  DoneWhenPort,
  WorkspacePort,
} from "@cairn/domain/Ports";
import type { ConversationSpec } from "@cairn/domain/Ports";
import {
  BranchName,
  BriefText,
  DoneWhenCommand,
  localWorkspaceOf,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Title,
  WorkspacePath,
} from "@cairn/domain/Types";
import type {
  LocalWorkspace,
  ThreadLineage,
  Workspace,
} from "@cairn/domain/Types";
import { ShellSidebarView } from "@cairn/domain/views/ShellSidebarView";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { ConversationCwd, PiHarness } from "@cairn/harness/pi/PiHarness";
import { UNPRICED_RECEIPT } from "@cairn/harness/pi/RunSettlement";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpPlatform, HttpServerRequest } from "effect/http";

import { AuthGate } from "../src/auth/AuthGate.ts";
import { BrainConfig } from "../src/config/BrainConfig.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { CheckpointPortLive } from "../src/ports/CheckpointPortLive.ts";
import { DoneWhenPortLive } from "../src/ports/DoneWhenPortLive.ts";
import { JudgeWork, JudgeWorkLive } from "../src/ports/JudgePortLive.ts";
import { PeerPlacements } from "../src/ports/PeerDelegationPortLive.ts";
import { ProjectRoots } from "../src/ports/ProjectRoots.ts";
import { WorkspacePortLive } from "../src/ports/WorkspacePortLive.ts";
import { makeFileRoutes } from "../src/routes/FileRoutes.ts";
import { TerminalShell } from "../src/terminal/TerminalSessions.ts";
import { ContentSearch } from "../src/workspace/ContentSearch.ts";
import { FolderFiles } from "../src/workspace/FolderFiles.ts";
import { PathSearch } from "../src/workspace/PathSearch.ts";
import { ThreadFolders } from "../src/workspace/ThreadFolders.ts";
import {
  answerEach,
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  freePort,
  pairDevice,
  postJson,
  send,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, BrainOptions, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const FOLDER_LIMIT = testLimit(120_000);

const PEER_MODEL = ModelSpec.make("faux/faux-peer");

const WHERE = "WHERE";

const Ticket = Schema.Struct({ ticket: Schema.String });

const checkout = (
  at: Option.Option<string> = Option.none()
): LocalWorkspace => ({
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.map(at, (found) => WorkspacePath.make(found)),
});

const worktree: LocalWorkspace = {
  _tag: "GitWorktree",
  baseRef: BranchName.make("main"),
  branch: Option.none(),
  path: Option.none(),
};

const pathOf = (workspace: Workspace): Option.Option<string> =>
  Option.flatMap(localWorkspaceOf(workspace), (held) => held.path);

const scratch: LocalWorkspace = { _tag: "ScratchDir", path: Option.none() };

const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf-8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();

const repoAt = (root: string, marker: string): string => {
  mkdirSync(root, { recursive: true });
  git(root, "init", "--quiet", "--initial-branch", "main");
  writeFileSync(path.join(root, marker), "here\n");
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "start");

  return realpathSync(root);
};

const boot = (options: BrainOptions) =>
  bootBrain(options).pipe(
    Effect.provideService(TerminalShell, { file: "/bin/sh", args: [] })
  );

const recordOf = (detail: ThreadDetail | null): Option.Option<ThreadRecord> =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const threadWhen = (
  brain: Brain,
  token: string,
  threadId: ThreadId,
  what: string,
  ready: (thread: ThreadRecord) => boolean
) =>
  withApi(brain, token, (api) =>
    eventually(
      what,
      Effect.map(api.ThreadDetailView.get(threadId), recordOf),
      Option.exists(ready)
    )
  ).pipe(Effect.map(Option.getOrThrow));

const addProject = (api: CairnClient, projectId: ProjectId, root: string) =>
  api.AddProject({
    projectId,
    title: Title.make("Folders"),
    root,
    isScratch: false,
  });

const launchOf = (
  workspace: LocalWorkspace,
  model: ModelSpec = FAUX_MODEL
) => ({
  title: Option.none(),
  model: Option.some(model),
  workspace,
  modeCeiling: "full-access" as const,
  permissions: { mode: "full-access" as const, allow: [] },
  budget: NO_LIMIT_BUDGET,
});

interface Ids {
  readonly projectId: ProjectId;
  readonly parent: ThreadId;
}

const idsFor = (name: string): Ids => ({
  projectId: ProjectId.make(`p-folder-${name}`),
  parent: ThreadId.make(`t-folder-${name}`),
});

const launchParent = (brain: Brain, token: string, ids: Ids, root: string) =>
  withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* addProject(api, ids.projectId, root);
      yield* api.LaunchProjectThread(
        {
          threadId: ids.parent,
          projectId: ids.projectId,
          launch: launchOf(checkout()),
        },
        { consistency: "strong" }
      );
    })
  ).pipe(
    Effect.andThen(
      threadWhen(
        brain,
        token,
        ids.parent,
        "the parent to launch",
        (thread) => thread.launched
      )
    )
  );

const subagentOf = (parent: ThreadId): Option.Option<ThreadLineage> =>
  Option.some({
    parentThreadId: parent,
    rootThreadId: parent,
    relation: "subagent",
  });

const launchChild = (
  brain: Brain,
  ids: Ids,
  child: ThreadId,
  workspace: LocalWorkspace,
  {
    lineage = subagentOf(ids.parent),
    doneWhen = "pwd",
    model = FAUX_MODEL,
  }: {
    readonly lineage?: Option.Option<ThreadLineage>;
    readonly doneWhen?: string;
    readonly model?: ModelSpec;
  } = {}
) =>
  brain.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RequestLaunch({
            threadId: child,
            projectId: ids.projectId,
            lineage,
            launch: launchOf(workspace, model),
            initialPrompt: Option.some(BriefText.make(`${WHERE} 1`)),
            doneWhen: Option.some(DoneWhenCommand.make(doneWhen)),
            forkFrom: Option.none(),
          })
        )
        .pipe(asSystem("test"));
    })
  );

const sayWhere = (brain: Brain) =>
  answerEach(brain, (asked) =>
    Option.exists(asked.lastUserText, (text) => text.includes(WHERE))
      ? toolTurn([["bash", { command: "pwd" }]])
      : textTurn("done")
  );

const ask = (brain: Brain, token: string, threadId: ThreadId, text: string) =>
  postJson(
    `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
    { text },
    bearer(token)
  );

const bashResults = (brain: Brain, threadId: ThreadId) =>
  Effect.map(brain.pi.readEntries(threadId), (entries) =>
    entries.flatMap((entry) =>
      (entry.model ?? []).flatMap((message) =>
        message.role === "toolResult"
          ? [
              message.content
                .flatMap((part) => (part.type === "text" ? [part.text] : []))
                .join("")
                .trim(),
            ]
          : []
      )
    )
  );

const fieldOf = (value: unknown, field: string): unknown =>
  Predicate.hasProperty(value, field) ? value[field] : undefined;

const checksOf = (brain: Brain, parent: ThreadId, child: ThreadId) =>
  Effect.map(brain.pi.readEntries(parent), (entries) =>
    entries.flatMap((entry) =>
      entry.kind === NOTE_ENTRY_KIND &&
      fieldOf(entry.data, "_tag") === "Settlement" &&
      fieldOf(entry.data, "childThreadId") === child
        ? [
            {
              status: fieldOf(fieldOf(entry.data, "check"), "status"),
              detail: fieldOf(fieldOf(entry.data, "check"), "detail"),
            },
          ]
        : []
    )
  );

const settledChecks = (
  brain: Brain,
  parent: ThreadId,
  child: ThreadId,
  count: number
) =>
  eventually(
    `${String(count)} settlements of ${child}`,
    checksOf(brain, parent, child),
    (checks) => checks.length >= count
  );

const listed = (brain: Brain, token: string, threadId: ThreadId) =>
  Effect.map(
    send(`${brain.server.baseUrl}/api/threads/${threadId}/files/list`, {
      headers: bearer(token),
    }),
    ({ status, body }) => {
      const entries = fieldOf(body, "entries");

      return {
        status,
        names: Array.isArray(entries)
          ? entries
              .map((entry) => String(fieldOf(entry, "name")))
              .filter((name) => name.startsWith("IN_"))
          : [],
        code: fieldOf(body, "code"),
      };
    }
  );

const terminalFolder = Effect.fnUntraced(function* (
  brain: Brain,
  token: string,
  threadId: ThreadId,
  report: string
) {
  const reply = yield* postJson(
    `${brain.server.baseUrl}/api/auth/ws-ticket`,
    {},
    bearer(token)
  );
  const { ticket } = yield* Schema.decodeUnknownEffect(Ticket)(reply.body);
  const frames: Array<string> = [];
  const ended = { closed: false };

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const socket = new WebSocket(
        `${brain.server.wsUrl}/api/threads/${threadId}/terminals/1?ticket=${ticket}`
      );

      socket.addEventListener("message", (event) => {
        const text = String(event.data);

        frames.push(text);

        if (text.includes('"Attached"')) {
          socket.send(
            JSON.stringify({
              _tag: "Input",
              data: `pwd > ${report}.next && mv ${report}.next ${report}\r`,
            })
          );
        }
      });
      socket.addEventListener("close", (event) => {
        frames.push(`closed:${String(event.code)}:${event.reason}`);
        ended.closed = true;
      });

      return socket;
    }),
    (socket) =>
      Effect.sync(() => {
        socket.close();
      })
  );
  yield* eventually(
    "the terminal to answer or close",
    Effect.sync(() => existsSync(report) || ended.closed),
    (answered) => answered
  );

  return {
    folder: existsSync(report)
      ? Option.some(readFileSync(report, "utf-8").trim())
      : Option.none(),
    frames,
  };
}, Effect.scoped);

const turnsOf = (brain: Brain, token: string, threadId: ThreadId) =>
  withApi(brain, token, (api) =>
    Effect.map(api.ChangedFilesView.get(threadId), (view) =>
      view === null
        ? []
        : view.turns.map((line) => [line.turn, line.capture._tag] as const)
    )
  );

const specFor = (
  threadId: ThreadId,
  projectId: ProjectId,
  workspace: LocalWorkspace
): ConversationSpec => ({
  threadId,
  projectId,
  lineage: Option.none(),
  role: "project",
  origin: Option.none(),
  projectTitle: Option.none(),
  model: Option.none(),
  workspace,
  permissions: { mode: "full-access", allow: [] },
});

const settleRun = (brain: Brain, threadId: ThreadId, runId: string) =>
  brain.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RecordRunState({
            threadId,
            runId: RunId.make(runId),
            report: {
              _tag: "Settled",
              at: yield* DateTime.now,
              outcome: "completed",
              errorClass: Option.none(),
              receipt: UNPRICED_RECEIPT,
              continuedBy: Option.none(),
            },
          })
        )
        .pipe(asSystem("test"));
    })
  );

const launchedWithNoPath = Effect.fnUntraced(function* (
  brain: Brain,
  token: string,
  ids: Ids,
  threadId: ThreadId,
  root: string,
  lineage: Option.Option<ThreadLineage>
) {
  yield* launchChild(brain, ids, threadId, checkout(), { lineage });
  yield* threadWhen(
    brain,
    token,
    threadId,
    "the launch to fail with no project",
    (thread) => thread.run.activity === "failed"
  );
  yield* withApi(brain, token, (api) => addProject(api, ids.projectId, root));
  yield* brain.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(new MarkLaunched({ threadId, workspace: checkout() }))
        .pipe(asSystem("test"));
    })
  );
});

const withSidebarBehind = (
  access: DomainAccess["Service"],
  shown: Option.Option<ShellSidebar> = Option.none()
) =>
  access.run(
    Effect.gen(function* () {
      const view = yield* ShellSidebarView;

      return DomainAccess.of({
        fill: (context) => access.fill(context),
        run: (effect) =>
          access.run(
            effect.pipe(
              Effect.provideService(ShellSidebarView, {
                ...view,
                watch: () => Stream.empty,
                get: () => Effect.succeed(shown),
              })
            )
          ),
      });
    })
  );

const withProjectUnreadable = (access: DomainAccess["Service"]) =>
  access.run(
    Effect.gen(function* () {
      const projects = yield* Project;

      return DomainAccess.of({
        fill: (context) => access.fill(context),
        run: (effect) =>
          access.run(
            effect.pipe(
              Effect.provideService(Project, {
                ...projects,
                get: () => Effect.die("the project could not be read"),
              })
            )
          ),
      });
    })
  );

const withThreadUnreadable = (access: DomainAccess["Service"]) =>
  access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      return DomainAccess.of({
        fill: (context) => access.fill(context),
        run: (effect) =>
          access.run(
            effect.pipe(
              Effect.provideService(Thread, {
                ...threads,
                get: () => Effect.die("the thread could not be read"),
              })
            )
          ),
      });
    })
  );

const answerOf = <A>(effect: Effect.Effect<A>) =>
  Effect.map(
    Effect.exit(effect),
    Exit.match({ onFailure: () => "failed", onSuccess: (a) => a })
  );

const nothingPlaced = Layer.succeed(
  PeerPlacements,
  PeerPlacements.of({
    placementOf: () => Effect.succeedNone,
    place: () => Effect.void,
    recordRemoteCheck: () => Effect.void,
    remoteCheck: () => Effect.succeedNone,
  })
);

const folderServices = (brain: Brain, access: DomainAccess["Service"]) =>
  Layer.build(
    Layer.mergeAll(
      CheckpointPortLive,
      DoneWhenPortLive,
      JudgeWorkLive,
      FolderFiles.layer,
      PathSearch.layer,
      ContentSearch.layer
    ).pipe(
      Layer.provideMerge(ThreadFolders.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          ProjectRoots.layer,
          ProjectRoots.conversationCwd.pipe(Layer.provide(ProjectRoots.layer))
        )
      ),
      Layer.provideMerge(
        Layer.mergeAll(
          nothingPlaced,
          Layer.succeed(DomainAccess, access),
          Layer.succeed(AuthGate, brain.server.authGate),
          Layer.succeed(PiHarness, brain.pi),
          NodeServices.layer
        )
      )
    )
  );

const capturesOf = (brain: Brain, token: string, threadId: ThreadId) =>
  withApi(brain, token, (api) =>
    Effect.map(
      api.ChangedFilesView.get(threadId),
      (view) =>
        new Map(
          (view?.turns ?? []).map((line) => [
            Option.getOrElse(line.runId, () => "launch"),
            line.capture._tag,
          ])
        )
    )
  );

describe("a thread's folder", () => {
  it.live(
    "is one folder for files, terminals, the agent, the done_when check and checkpoints, before and after a restart",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-agree-");
        const ids = idsFor("agree");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const dataDir = path.join(dir, "brain");
        const children = [
          [ThreadId.make("c-folder-checkout"), checkout()],
          [ThreadId.make("c-folder-worktree"), worktree],
          [ThreadId.make("c-folder-scratch"), scratch],
        ] as const;
        const first = yield* boot({ dataDir });
        const device = yield* pairDevice(first, "Folder laptop");

        yield* sayWhere(first);
        yield* launchParent(first, device.token, ids, root);

        const seen = (brain: Brain, round: number) =>
          Effect.forEach(children, ([child, workspace]) =>
            Effect.gen(function* () {
              yield* round === 1
                ? launchChild(brain, ids, child, workspace)
                : ask(brain, device.token, child, `${WHERE} 2`);

              const checks = yield* settledChecks(
                brain,
                ids.parent,
                child,
                round
              );
              const thread = yield* threadWhen(
                brain,
                device.token,
                child,
                "the child to be launched",
                (found) => found.launched
              );
              const folder = Option.getOrThrow(pathOf(thread.workspace));
              const marker = `IN_${child}_${String(round)}`;

              writeFileSync(path.join(folder, marker), "");

              const files = yield* listed(brain, device.token, child);
              const terminal = yield* terminalFolder(
                brain,
                device.token,
                child,
                path.join(dir, `${child}-${String(round)}`)
              );
              const turns =
                workspace._tag === "ScratchDir"
                  ? []
                  : yield* eventually(
                      "the checkpoints",
                      turnsOf(brain, device.token, child),
                      (found) => found.length > round
                    );

              return {
                kind: workspace._tag,
                bash: (yield* bashResults(brain, child)).at(-1) === folder,
                check: checks.at(-1),
                files: files.names.includes(marker),
                terminal: Option.contains(terminal.folder, folder),
                turns: turns.every(([, tag]) => tag === "Captured"),
                expected: folder,
                isRoot: folder === root,
              };
            })
          );

        const before = yield* seen(first, 1);

        yield* first.stop;

        const second = yield* boot({ dataDir });

        yield* sayWhere(second);

        const after = yield* seen(second, 2);

        yield* second.stop;

        for (const row of [...before, ...after]) {
          expect(row).toStrictEqual({
            kind: row.kind,
            bash: true,
            check: { status: "met", detail: row.expected },
            files: true,
            terminal: true,
            turns: true,
            expected: row.expected,
            isRoot: row.kind === "ProjectCheckout",
          });
        }
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "stays the recorded path for the done_when check when the project is added again at another root",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-moved-");
        const ids = idsFor("moved");
        const child = ThreadId.make("c-folder-moved");
        const root = repoAt(path.join(dir, "first"), "IN_FIRST");
        const other = repoAt(path.join(dir, "second"), "IN_SECOND");
        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* sayWhere(brain);
        yield* launchParent(brain, device.token, ids, root);
        yield* launchChild(brain, ids, child, checkout());
        yield* settledChecks(brain, ids.parent, child, 1);
        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.RemoveProject({ projectId: ids.projectId });
            yield* addProject(api, ids.projectId, other);
          })
        );
        yield* eventually(
          "the project's new root to be read",
          send(
            `${brain.server.baseUrl}/api/projects/${ids.projectId}/files/search?q=IN_SECOND`,
            { headers: bearer(device.token) }
          ),
          (reply) => JSON.stringify(reply.body).includes("IN_SECOND")
        );
        yield* ask(brain, device.token, child, `${WHERE} 2`);

        const checks = yield* settledChecks(brain, ids.parent, child, 2);
        const bash = yield* bashResults(brain, child);
        const files = yield* listed(brain, device.token, child);

        yield* brain.stop;

        expect({
          bash: bash.at(-1),
          files: files.names,
          check: checks.at(-1),
        }).toStrictEqual({
          bash: root,
          files: ["IN_FIRST"],
          check: { status: "met", detail: root },
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "stays the recorded path for the done_when check when the project was removed before a restart",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-removed-");
        const ids = idsFor("removed");
        const child = ThreadId.make("c-folder-removed");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const dataDir = path.join(dir, "brain");
        const first = yield* boot({ dataDir });
        const device = yield* pairDevice(first, "Folder laptop");

        yield* sayWhere(first);
        yield* launchParent(first, device.token, ids, root);
        yield* launchChild(first, ids, child, checkout());
        yield* settledChecks(first, ids.parent, child, 1);
        yield* withApi(first, device.token, (api) =>
          api.RemoveProject(
            { projectId: ids.projectId },
            { consistency: "strong" }
          )
        );
        yield* first.stop;

        const second = yield* boot({ dataDir });

        yield* sayWhere(second);
        yield* ask(second, device.token, child, `${WHERE} 2`);

        const checks = yield* settledChecks(second, ids.parent, child, 2);
        const bash = yield* bashResults(second, child);
        const files = yield* listed(second, device.token, child);

        yield* second.stop;

        expect({
          bash: bash.at(-1),
          files: files.names,
          check: checks.at(-1),
        }).toStrictEqual({
          bash: root,
          files: ["IN_PROJECT"],
          check: { status: "met", detail: root },
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "is the project's root for checkpoints as for files when a launched checkout names no path, after the project is removed too",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-pathless-");
        const ids = idsFor("pathless");
        const child = ThreadId.make("c-folder-pathless");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* launchedWithNoPath(
          brain,
          device.token,
          ids,
          child,
          root,
          Option.none()
        );

        const seenAfter = Effect.fnUntraced(function* (runId: string) {
          yield* settleRun(brain, child, runId);

          const recorded = yield* eventually(
            `the checkpoint of ${runId}`,
            capturesOf(brain, device.token, child),
            (found) => found.has(runId),
            testLimit(5000)
          );
          const files = yield* listed(brain, device.token, child);

          return { files: files.names, capture: recorded.get(runId) };
        });

        const here = yield* seenAfter("r-pathless");

        yield* withApi(brain, device.token, (api) =>
          api.RemoveProject({ projectId: ids.projectId })
        );

        const removed = yield* seenAfter("r-removed");

        yield* brain.stop;

        const seen = { files: ["IN_PROJECT"], capture: "Captured" };

        expect({ here, removed }).toStrictEqual({ here: seen, removed: seen });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live.each([
    ["no path", () => checkout()],
    ["a path on this brain", (here: string) => checkout(Option.some(here))],
  ] as const)(
    "is none on this brain for a subagent a peer brain runs, asked for with %s, even once the placements cannot be read",
    ([, workspaceAt]) =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-peer-");
        const ids = idsFor("peer");
        const child = ThreadId.make("c-folder-peer");
        const here = repoAt(path.join(dir, "here"), "IN_HERE");
        const there = repoAt(path.join(dir, "there"), "IN_THERE");
        const port = yield* freePort;
        const homeOptions = {
          dataDir: path.join(dir, "a"),
          patch: {
            port: Option.some(port),
            publicUrl: Option.some(`http://127.0.0.1:${String(port)}`),
          },
        };
        const a = yield* boot(homeOptions);
        const b = yield* boot({
          dataDir: path.join(dir, "b"),
          fauxModels: ["faux-1", "faux-peer"],
        });
        const deviceA = yield* pairDevice(a, "Here laptop");
        const deviceB = yield* pairDevice(b, "There laptop");
        const code = yield* b.server.authGate.issuePairingCode();

        yield* postJson(
          `${a.server.baseUrl}/api/peers/link`,
          { baseUrl: b.server.baseUrl, pairingCode: code.code },
          bearer(deviceA.token)
        );
        yield* sayWhere(a);
        yield* sayWhere(b);
        yield* withApi(b, deviceB.token, (api) =>
          addProject(api, ids.projectId, there)
        );
        yield* launchParent(a, deviceA.token, ids, here);
        yield* launchChild(a, ids, child, workspaceAt(here), {
          doneWhen: "pwd; touch CHECKED",
          model: PEER_MODEL,
        });

        const checks = yield* settledChecks(a, ids.parent, child, 1);
        const held = yield* threadWhen(
          a,
          deviceA.token,
          child,
          "the child's record here",
          (thread) => thread.launched
        );

        const seenHere = Effect.fnUntraced(function* (
          brain: Brain,
          round: number
        ) {
          const files = yield* listed(brain, deviceA.token, child);
          const changes = yield* send(
            `${brain.server.baseUrl}/api/threads/${child}/changes?scope=commits`,
            { headers: bearer(deviceA.token) }
          );
          const terminal = yield* terminalFolder(
            brain,
            deviceA.token,
            child,
            path.join(dir, `terminal-here-${String(round)}`)
          );

          yield* settleRun(brain, child, `r-check-forgotten-${String(round)}`);

          const forgotten = yield* settledChecks(
            brain,
            ids.parent,
            child,
            round + 1
          );

          return {
            files: [files.status, files.names, files.code],
            changes: [changes.status, fieldOf(changes.body, "code")],
            terminal: terminal.folder,
            forgotten: fieldOf(forgotten.at(-1), "status"),
            checked: existsSync(path.join(here, "CHECKED")),
          };
        });

        const bash = yield* bashResults(b, child);
        const filesThere = yield* listed(b, deviceB.token, child);
        const placed = yield* seenHere(a, 1);

        yield* a.stop;

        const placements = path.join(homeOptions.dataDir, "placements.json");
        const recorded = readFileSync(placements, "utf-8");

        writeFileSync(placements, "{ not readable");

        const again = yield* boot(homeOptions);

        yield* sayWhere(again);

        const unread = yield* seenHere(again, 2);

        yield* b.stop;
        yield* again.stop;

        const refusedHere = {
          files: [409, [], "no_folder"],
          changes: [409, "no_folder"],
          terminal: Option.none(),
          forgotten: "not_run",
          checked: false,
        };

        expect({
          placedOnPeer: recorded.includes(child),
          recordedPath: pathOf(held.workspace),
          bash: bash.at(-1),
          check: checks.at(0),
          checkedThere: existsSync(path.join(there, "CHECKED")),
          filesThere: filesThere.names,
          placed,
          unread,
        }).toStrictEqual({
          placedOnPeer: true,
          recordedPath: Option.none(),
          bash: there,
          check: { status: "met", detail: there },
          checkedThere: true,
          filesThere: ["IN_THERE"],
          placed: refusedHere,
          unread: refusedHere,
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "is none for a launched subagent whose checkout names no path, before any peer is recorded for it",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-delegating-");
        const ids = idsFor("delegating");
        const child = ThreadId.make("c-folder-delegating");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* launchedWithNoPath(
          brain,
          device.token,
          ids,
          child,
          root,
          subagentOf(ids.parent)
        );

        const services = yield* folderServices(brain, brain.access);
        const captured = yield* Context.get(services, CheckpointPort).capture({
          threadId: child,
          projectId: ids.projectId,
          workspace: checkout(),
          turn: 0,
          runId: Option.none(),
          previous: Option.none(),
        });
        const check = yield* Context.get(services, DoneWhenPort).check({
          threadId: child,
          runId: RunId.make("r-delegating"),
          workspace: checkout(),
          command: Option.some(DoneWhenCommand.make("touch CHECKED")),
        });
        const files = yield* listed(brain, device.token, child);

        yield* brain.stop;

        expect({
          captured,
          check,
          checked: existsSync(path.join(root, "CHECKED")),
          files,
        }).toStrictEqual({
          captured: { _tag: "Unavailable", reason: "no_folder" },
          check: Option.some({
            status: "not_run",
            detail: Option.some(
              "The thread has no folder on this brain to run in."
            ),
          }),
          checked: false,
          files: { status: 409, names: [], code: "no_folder" },
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "comes from the project's own record, so a sidebar behind it hides no folder and a failed read is never no folder",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-unread-");
        const ids = idsFor("unread");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* launchedWithNoPath(
          brain,
          device.token,
          ids,
          ids.parent,
          root,
          Option.none()
        );

        const seenWith = Effect.fnUntraced(function* (
          access: DomainAccess["Service"]
        ) {
          const services = yield* folderServices(brain, access);
          const cwdOf = Context.get(services, ConversationCwd);
          const fileRoutes = yield* makeFileRoutes.pipe(
            Effect.provideContext(services)
          );
          const at = `/api/threads/${ids.parent}/files/list`;
          const list = Option.getOrThrow(
            fileRoutes(
              HttpServerRequest.fromWeb(
                new Request(`http://127.0.0.1${at}`, {
                  headers: bearer(device.token),
                })
              ),
              at
            )
          );
          return {
            folder: yield* answerOf(
              Context.get(services, ThreadFolders).folderOf(ids.parent)
            ),
            opened: yield* answerOf(
              cwdOf(specFor(ids.parent, ids.projectId, checkout()))
            ),
            openedAtPath: yield* answerOf(
              cwdOf(
                specFor(ids.parent, ids.projectId, checkout(Option.some(dir)))
              )
            ),
            judged: yield* answerOf(
              Context.get(services, JudgeWork).folderOf(ids.parent)
            ),
            check: yield* answerOf(
              Context.get(services, DoneWhenPort).check({
                threadId: ids.parent,
                runId: RunId.make("r-unread"),
                workspace: checkout(),
                command: Option.some(DoneWhenCommand.make("pwd")),
              })
            ),
            captured: yield* answerOf(
              Effect.map(
                Context.get(services, CheckpointPort).capture({
                  threadId: ids.parent,
                  projectId: ids.projectId,
                  workspace: checkout(),
                  turn: 5,
                  runId: Option.none(),
                  previous: Option.none(),
                }),
                (outcome) => outcome._tag
              )
            ),
            list: yield* answerOf(
              Effect.map(list, (reply) => reply.status).pipe(
                Effect.provide(
                  HttpPlatform.layer.pipe(Layer.provide(NodeServices.layer))
                ),
                Effect.scoped
              )
            ),
          };
        });

        const behind = yield* seenWith(yield* withSidebarBehind(brain.access));
        const unreadable = yield* seenWith(
          yield* withProjectUnreadable(brain.access)
        );
        const threadUnreadable = yield* seenWith(
          yield* withThreadUnreadable(brain.access)
        );

        yield* brain.stop;

        const failed = {
          folder: "failed",
          openedAtPath: Option.some(dir),
          judged: "failed",
          check: Option.some({
            status: "not_run",
            detail: Option.some("The check could not start."),
          }),
          captured: "failed",
          list: "failed",
        };

        expect({ behind, unreadable, threadUnreadable }).toStrictEqual({
          behind: {
            folder: Option.some(root),
            opened: Option.some(root),
            openedAtPath: Option.some(dir),
            judged: Option.some(root),
            check: Option.some({ status: "met", detail: Option.some(root) }),
            captured: "Captured",
            list: 200,
          },
          unreadable: { ...failed, opened: "failed" },
          threadUnreadable: { ...failed, opened: Option.some(root) },
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "is none while a worktree is prepared and after its preparation fails",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-preparing-");
        const ids = idsFor("preparing");
        const child = ThreadId.make("c-folder-preparing");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const gate = path.join(dir, "gate");

        mkdirSync(path.join(root, ".cairn"));
        execFileSync("mkfifo", [gate]);
        writeFileSync(
          path.join(root, ".cairn", "worktree-setup"),
          `#!/bin/sh\necho ready > ${gate}.reached\ncat ${gate}\nexit 1\n`,
          { mode: 0o755 }
        );

        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* sayWhere(brain);
        yield* launchParent(brain, device.token, ids, root);
        yield* launchChild(brain, ids, child, worktree);
        yield* eventually(
          "the setup script to wait",
          Effect.sync(() => existsSync(`${gate}.reached`)),
          (reached) => reached
        );

        const during = yield* listed(brain, device.token, child);

        writeFileSync(gate, "go\n");
        yield* threadWhen(
          brain,
          device.token,
          child,
          "the launch to fail",
          (thread) => thread.run.activity === "failed"
        );

        const after = yield* listed(brain, device.token, child);

        yield* brain.stop;

        expect([during, after]).toStrictEqual([
          { status: 409, names: [], code: "no_folder" },
          { status: 409, names: [], code: "no_folder" },
        ]);
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "is the project's root for every feature once a checkout that asked for another path has launched",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-asked-");
        const ids = idsFor("asked");
        const child = ThreadId.make("c-folder-asked");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const asked = repoAt(path.join(dir, "asked"), "IN_ASKED");
        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* sayWhere(brain);
        yield* launchParent(brain, device.token, ids, root);
        yield* launchChild(brain, ids, child, checkout(Option.some(asked)));

        const checks = yield* settledChecks(brain, ids.parent, child, 1);
        const files = yield* listed(brain, device.token, child);

        yield* brain.stop;

        expect({ check: checks.at(-1), files: files.names }).toStrictEqual({
          check: { status: "met", detail: root },
          files: ["IN_PROJECT"],
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "is said to be gone, and replaced by no other folder, once it is deleted from the brain's host",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-gone-");
        const ids = idsFor("gone");
        const child = ThreadId.make("c-folder-gone");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* sayWhere(brain);
        yield* launchParent(brain, device.token, ids, root);
        yield* launchChild(brain, ids, child, worktree);
        yield* settledChecks(brain, ids.parent, child, 1);

        const thread = yield* threadWhen(
          brain,
          device.token,
          child,
          "the child",
          (found) => found.launched
        );
        const folder = Option.getOrThrow(pathOf(thread.workspace));

        yield* eventually(
          "the checkpoint of the first run",
          turnsOf(brain, device.token, child),
          (found) => found.length > 1
        );
        rmSync(folder, { recursive: true, force: true });
        yield* ask(brain, device.token, child, `${WHERE} 2`);

        const checks = yield* settledChecks(brain, ids.parent, child, 2);
        const turns = yield* eventually(
          "the checkpoint of the second run",
          turnsOf(brain, device.token, child),
          (found) => found.length > 2
        );
        const bash = yield* bashResults(brain, child);
        const get = (tail: string) =>
          send(`${brain.server.baseUrl}/api/threads/${child}/${tail}`, {
            headers: bearer(device.token),
          });
        const routes = {
          list: yield* get("files/list"),
          read: yield* get("files/read?path=IN_PROJECT"),
          search: yield* get("files/search?q=IN"),
          contents: yield* get("files/contents?q=here"),
          changes: yield* get("changes?from=base&to=worktree"),
        };
        const terminal = yield* terminalFolder(
          brain,
          device.token,
          child,
          path.join(dir, "terminal-gone")
        );

        yield* brain.stop;

        const named = (value: unknown) =>
          JSON.stringify(value ?? null).includes(folder);

        expect({
          bash: named(bash.at(-1)),
          check: [checks.at(-1)?.status, named(checks.at(-1)?.detail)],
          turns: turns.map(([, tag]) => tag),
          list: [routes.list.status, named(routes.list.body)],
          read: [routes.read.status, named(routes.read.body)],
          search: [routes.search.status, named(routes.search.body)],
          contents: [routes.contents.status, named(routes.contents.body)],
          changes: [routes.changes.status, named(routes.changes.body)],
          terminal: terminal.folder,
          recreated: existsSync(folder),
        }).toStrictEqual({
          bash: true,
          check: ["not_run", true],
          turns: ["Captured", "Captured", "Failed"],
          list: [404, true],
          read: [404, true],
          search: [404, true],
          contents: [404, true],
          changes: [503, true],
          terminal: Option.none(),
          recreated: false,
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "is refused by the listing and by both searches once a file has taken its place",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-file-");
        const ids = idsFor("file");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* launchParent(brain, device.token, ids, root);

        const seen = Effect.forEach(
          ["list", "search?q=IN", "contents?q=here"],
          (tail) =>
            Effect.map(
              send(
                `${brain.server.baseUrl}/api/threads/${ids.parent}/files/${tail}`,
                { headers: bearer(device.token) }
              ),
              ({ status, body }) => ({
                status,
                code: fieldOf(body, "code"),
                named: JSON.stringify(body ?? null).includes("IN_PROJECT"),
              })
            )
        );
        const before = yield* seen;

        rmSync(root, { recursive: true, force: true });
        writeFileSync(root, "here\n");

        const after = yield* seen;

        yield* brain.stop;

        const found = { status: 200, code: undefined, named: true };
        const refused = { status: 409, code: "not_a_directory", named: false };

        expect({ before, after }).toStrictEqual({
          before: [found, found, found],
          after: [refused, refused, refused],
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "is prepared from the project's new root once it is added again, while the sidebar still shows the old one",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-readded-");
        const ids = idsFor("readded");
        const first = repoAt(path.join(dir, "first"), "IN_FIRST");
        const second = repoAt(path.join(dir, "second"), "IN_SECOND");
        const brain = yield* boot({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Folder laptop");

        yield* withApi(brain, device.token, (api) =>
          addProject(api, ids.projectId, first)
        );

        const rootIn = (sidebar: Option.Option<ShellSidebar>) =>
          Option.flatMap(sidebar, ({ projects }) =>
            Option.fromUndefinedOr(
              projects.find(({ projectId }) => projectId === ids.projectId)
                ?.root
            )
          );
        const old = yield* eventually(
          "the sidebar to show the first root",
          brain.access
            .run(
              Effect.gen(function* () {
                const view = yield* ShellSidebarView;

                return yield* view.get(BRAIN_KEY);
              })
            )
            .pipe(Effect.orDie),
          (sidebar) => Option.contains(rootIn(sidebar), first)
        );

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.RemoveProject({ projectId: ids.projectId });
            yield* addProject(api, ids.projectId, second);
          })
        );

        const services = yield* Layer.build(
          WorkspacePortLive.pipe(
            Layer.provide(ProjectRoots.layer),
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(
                  DomainAccess,
                  yield* withSidebarBehind(brain.access, old)
                ),
                BrainConfig.layerFrom(testConfigInput(path.join(dir, "trees")))
              ).pipe(
                Layer.provideMerge(
                  Layer.mergeAll(
                    NodeServices.layer,
                    SecureRandom.layerWebCrypto
                  )
                )
              )
            )
          )
        );
        const prepared = yield* Effect.forEach(
          [
            [ThreadId.make("c-readded-checkout"), checkout()],
            [ThreadId.make("c-readded-worktree"), worktree],
          ] as const,
          ([threadId, workspace]) =>
            Effect.map(
              Context.get(services, WorkspacePort).prepare({
                threadId,
                projectId: ids.projectId,
                workspace,
              }),
              ({ path: at }) => Option.getOrThrow(at)
            )
        );

        yield* brain.stop;

        expect({
          shown: rootIn(old),
          checkout: prepared[0],
          worktree: ["IN_FIRST", "IN_SECOND"].filter((marker) =>
            existsSync(path.join(prepared[1] ?? "", marker))
          ),
        }).toStrictEqual({
          shown: Option.some(first),
          checkout: second,
          worktree: ["IN_SECOND"],
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );

  it.live(
    "is the project's root for a conversation whose checkout names no path, before the sidebar is first read",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-folder-cold-");
        const ids = idsFor("cold");
        const root = repoAt(path.join(dir, "project"), "IN_PROJECT");
        const dataDir = path.join(dir, "brain");
        const first = yield* boot({ dataDir });
        const device = yield* pairDevice(first, "Folder laptop");

        yield* launchParent(first, device.token, ids, root);
        yield* first.stop;

        const second = yield* boot({ dataDir });
        const context = yield* Layer.build(
          ProjectRoots.conversationCwd.pipe(
            Layer.provideMerge(ProjectRoots.layer),
            Layer.provide(Layer.succeed(DomainAccess, second.access))
          )
        );
        const folder = yield* Context.get(
          context,
          ConversationCwd
        )(specFor(ids.parent, ids.projectId, checkout()));
        const recorded = yield* Context.get(context, ProjectRoots).recorded(
          ids.projectId
        );

        yield* second.stop;

        expect({ folder, recorded }).toStrictEqual({
          folder: Option.some(root),
          recorded: Option.some(root),
        });
      }).pipe(Effect.scoped),
    FOLDER_LIMIT
  );
});
