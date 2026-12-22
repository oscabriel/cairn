import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { ChangesSummary, FilePatch } from "@cairn/domain/wire/Changes";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import { peerToken } from "../src/auth/Tokens.ts";
import { PATCH_BYTE_LIMIT } from "../src/workspace/CheckpointDiff.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  respond,
  send,
  textTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient, Reply } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const CHANGES_LIMIT = testLimit(120_000);

const IDS = {
  projectId: ProjectId.make("p-e2e-changes"),
  threadId: ThreadId.make("t-e2e-changes"),
};

const PEER_SECRET = "changes-peer-secret-0123456789abcdef";

const PEER_BRAIN = "brain-changes-peer";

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

const lines = (count: number, word: string) =>
  Array.from(
    { length: count },
    (_, index) => `${word} ${String(index)}\n`
  ).join("");

const write = (root: string, name: string, text: string) => {
  writeFileSync(path.join(root, name), text);
};

const projectRepo = (dir: string): string => {
  const root = path.join(dir, "repo");

  mkdirSync(path.join(root, "src"), { recursive: true });
  git(root, "init", "--quiet", "--initial-branch", "main");
  write(root, "notes.txt", lines(3, "note"));
  write(root, "plan.md", lines(2, "plan"));
  write(root, path.join("src", "beds.ts"), lines(4, "bed"));
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "start");

  return root;
};

const decodeSummary = Schema.decodeUnknownOption(ChangesSummary);

const decodePatch = Schema.decodeUnknownOption(FilePatch);

const summaryOf = (reply: Reply) =>
  Option.getOrThrow(decodeSummary(reply.body));

const patchOf = (reply: Reply) => Option.getOrThrow(decodePatch(reply.body));

const fieldOf = (body: unknown, field: string): unknown =>
  Predicate.hasProperty(body, field) ? body[field] : undefined;

const launch = (api: CairnClient, root: string) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: IDS.projectId,
      title: Title.make("Changes"),
      root,
      isScratch: false,
    });
    yield* api.LaunchProjectThread(
      {
        threadId: IDS.threadId,
        projectId: IDS.projectId,
        launch: {
          title: Option.none(),
          model: Option.some(FAUX_MODEL),
          workspace: {
            _tag: "ProjectCheckout",
            branch: Option.none(),
            path: Option.none(),
          },
          modeCeiling: "full-access",
          permissions: { mode: "full-access", allow: [] },
          budget: NO_LIMIT_BUDGET,
        },
      },
      { consistency: "strong" }
    );
  });

const harnessIdle = (brain: Brain) =>
  eventually(
    "the thread to go idle in the harness",
    brain.pi.waitForIdle(IDS.threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const capturedTurns = (reply: Reply): ReadonlyArray<number> =>
  Option.match(decodeSummary(reply.body), {
    onNone: () => [],
    onSome: (summary) =>
      summary.checkpoints
        .filter((mark) => mark.captured)
        .map((mark) => mark.turn),
  });

describe("the changes routes", () => {
  it.live(
    "lists a turn's, the thread's and the folder's uncommitted changes and serves each file's patch within its budget",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-changes-");
        const root = projectRepo(dir);
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Changes laptop");
        const changes = `${brain.server.baseUrl}/api/threads/${IDS.threadId}/changes`;
        const get = (query: string, token = device.token) =>
          send(`${changes}${query}`, { headers: bearer(token) });
        const runTurn = (turn: number) =>
          Effect.gen(function* () {
            yield* harnessIdle(brain);
            yield* respond(brain, [textTurn(`Turn ${String(turn)} done.`)]);
            yield* postJson(
              `${brain.server.baseUrl}/api/threads/${IDS.threadId}/messages`,
              { text: `Run turn ${String(turn)}.` },
              bearer(device.token)
            );
            yield* eventually(
              `checkpoint ${String(turn)} to be captured`,
              get(""),
              (reply) => capturedTurns(reply).includes(turn)
            );
          });

        yield* withApi(brain, device.token, (api) => launch(api, root));
        yield* eventually("the launch checkpoint", get(""), (reply) =>
          capturedTurns(reply).includes(0)
        );

        write(root, "notes.txt", `${lines(3, "note")}a fourth note\n`);
        yield* runTurn(1);

        write(root, path.join("src", "beds.ts"), lines(2, "bed"));
        yield* runTurn(2);

        const lastTurn = summaryOf(yield* get(""));
        const turnTwo = summaryOf(yield* get("?to=2"));
        const turnOne = summaryOf(yield* get("?to=1"));
        const thread = summaryOf(yield* get("?from=base&to=latest"));

        write(root, "plan.md", lines(5, "plan"));
        write(root, "fresh.txt", "new and untracked\n");
        write(root, "seeds.bin", "seed\0packet\0");
        write(root, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
        write(root, path.join("src", "beds.ts"), "bed  0\nbed 1\n");

        const uncommitted = summaryOf(yield* get("?from=latest&to=worktree"));
        const ignoringWhitespace = summaryOf(
          yield* get("?from=latest&to=worktree&whitespace=ignore")
        );
        const snapshot = Option.getOrThrow(
          Option.flatMap(uncommitted.range, (range) =>
            range.to._tag === "WorkingTree"
              ? Option.some(range.to.tree)
              : Option.none()
          )
        );
        const seedsPatch = patchOf(
          yield* get(`?from=2&to=tree:${snapshot}&path=seeds.bin`)
        );
        const lockPatch = patchOf(
          yield* get(`?from=2&to=tree:${snapshot}&path=pnpm-lock.yaml`)
        );
        const bedsIgnoringWhitespace = patchOf(
          yield* get(
            `?from=2&to=tree:${snapshot}&path=src/beds.ts&whitespace=ignore`
          )
        );
        const bedsPatch = patchOf(yield* get("?from=1&to=2&path=src/beds.ts"));
        const absolutePatch = patchOf(
          yield* get(
            `?from=1&to=2&path=${encodeURIComponent(path.join(root, "src", "beds.ts"))}`
          )
        );

        expect({
          lastTurn: lastTurn.range,
          lastFiles: lastTurn.files,
          turnTwo: turnTwo.files.map((file) => file.path),
          turnOne: turnOne.files,
          thread: thread.files.map((file) => file.path),
          threadRange: thread.range,
          uncommitted: uncommitted.files.map((file) => [
            file.path,
            file.kind,
            file.added,
            file.removed,
          ]),
          ignoringWhitespace: ignoringWhitespace.files.map((file) => file.path),
          uncommittedFrom: Option.map(uncommitted.range, (range) => [
            range.from,
            range.to._tag,
          ]),
          checkpoints: thread.checkpoints.map((mark) => [
            mark.turn,
            mark.captured,
            mark.files,
          ]),
        }).toStrictEqual({
          lastTurn: Option.some({
            from: 1,
            to: { _tag: "Checkpoint", turn: 2 },
          }),
          lastFiles: [
            {
              path: "src/beds.ts",
              kind: "text",
              added: Option.some(0),
              removed: Option.some(2),
            },
          ],
          turnTwo: ["src/beds.ts"],
          turnOne: [
            {
              path: "notes.txt",
              kind: "text",
              added: Option.some(1),
              removed: Option.some(0),
            },
          ],
          thread: ["notes.txt", "src/beds.ts"],
          threadRange: Option.some({
            from: 0,
            to: { _tag: "Checkpoint", turn: 2 },
          }),
          uncommitted: [
            ["fresh.txt", "text", Option.some(1), Option.some(0)],
            ["plan.md", "text", Option.some(3), Option.some(0)],
            ["pnpm-lock.yaml", "generated", Option.some(1), Option.some(0)],
            ["seeds.bin", "binary", Option.none(), Option.none()],
            ["src/beds.ts", "text", Option.some(1), Option.some(1)],
          ],
          ignoringWhitespace: [
            "fresh.txt",
            "plan.md",
            "pnpm-lock.yaml",
            "seeds.bin",
          ],
          uncommittedFrom: Option.some([2, "WorkingTree"]),
          checkpoints: [
            [0, true, 0],
            [1, true, 1],
            [2, true, 1],
          ],
        });
        expect({
          kind: bedsPatch.kind,
          truncated: bedsPatch.truncated,
          removed: bedsPatch.patch
            .split("\n")
            .filter((line) => line.startsWith("-bed")),
        }).toStrictEqual({
          kind: "text",
          truncated: false,
          removed: ["-bed 2", "-bed 3"],
        });
        expect({
          absolute: absolutePatch,
          seeds: [seedsPatch.kind, seedsPatch.patch],
          lock: [
            lockPatch.kind,
            lockPatch.patch.includes("+lockfileVersion: '9.0'"),
          ],
          bedsIgnoringWhitespace: [
            bedsIgnoringWhitespace.kind,
            bedsIgnoringWhitespace.patch,
          ],
        }).toStrictEqual({
          absolute: bedsPatch,
          seeds: ["binary", ""],
          lock: ["generated", true],
          bedsIgnoringWhitespace: ["text", ""],
        });

        write(root, "huge.txt", lines(40_000, "a long generated line"));

        const withHuge = summaryOf(yield* get("?from=latest&to=worktree"));
        const tree = Option.getOrThrow(
          Option.flatMap(withHuge.range, (range) =>
            range.to._tag === "WorkingTree"
              ? Option.some(range.to.tree)
              : Option.none()
          )
        );
        const huge = patchOf(
          yield* get(`?from=2&to=tree:${tree}&path=huge.txt`)
        );

        expect({
          listed: withHuge.files.map((file) => file.path),
          truncated: huge.truncated,
          withinBudget: Buffer.byteLength(huge.patch) <= PATCH_BYTE_LIMIT,
          endsOnALine: huge.patch.endsWith("\n"),
          startsWithHeader: huge.patch.startsWith("diff --git a/huge.txt"),
        }).toStrictEqual({
          listed: [
            "fresh.txt",
            "huge.txt",
            "plan.md",
            "pnpm-lock.yaml",
            "seeds.bin",
            "src/beds.ts",
          ],
          truncated: true,
          withinBudget: true,
          endsOnALine: true,
          startsWithHeader: true,
        });

        const issued = yield* brain.server.authGate.issuePairingCode();
        const linked = yield* postJson(
          `${brain.server.baseUrl}/api/auth/pair`,
          {
            code: issued.code,
            label: "Changes peer",
            peer: {
              brainId: PEER_BRAIN,
              name: "Changes peer",
              baseUrl: "http://127.0.0.1:9",
              secret: PEER_SECRET,
            },
          }
        );
        const outside = yield* get("?to=2&path=../outside.txt");
        const absoluteOutside = yield* get(
          `?to=2&path=${encodeURIComponent(path.join(dir, "outside.txt"))}`
        );
        const asPeer = yield* get("?to=2", peerToken(PEER_BRAIN, PEER_SECRET));
        const anonymous = yield* send(changes);
        const unknownTurn = yield* get("?to=9");
        const badRange = yield* get("?to=two");
        const unknownThread = yield* send(
          `${brain.server.baseUrl}/api/threads/t-nobody/changes`,
          { headers: bearer(device.token) }
        );

        expect({
          linked: linked.status,
          outside: [outside.status, fieldOf(outside.body, "code")],
          absoluteOutside: [
            absoluteOutside.status,
            fieldOf(absoluteOutside.body, "code"),
          ],
          asPeer: [asPeer.status, fieldOf(asPeer.body, "code")],
          anonymous: anonymous.status,
          unknownTurn: [unknownTurn.status, fieldOf(unknownTurn.body, "code")],
          badRange: badRange.status,
          unknownThread: unknownThread.status,
        }).toStrictEqual({
          linked: 200,
          outside: [403, "outside_folder"],
          absoluteOutside: [403, "outside_folder"],
          asPeer: [403, "forbidden"],
          anonymous: 401,
          unknownTurn: [404, "no_checkpoint"],
          badRange: 400,
          unknownThread: 404,
        });

        yield* brain.stop;
      }),
    CHANGES_LIMIT
  );
});
