import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { CommitId } from "@cairn/domain/aggregates/Checkpoint";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import { FilePatch } from "../src/workspace/CheckpointDiff.ts";
import {
  branchSummary,
  commitList,
  CommitList,
  commitSummary,
  REVIEW_COMMIT_LIMIT,
  reviewPatch,
  ReviewSummary,
} from "../src/workspace/ReviewScopes.ts";
import type { ReviewSummary as Summary } from "../src/workspace/ReviewScopes.ts";
import {
  bearer,
  bootBrain,
  FAUX_MODEL,
  pairDevice,
  send,
  withApi,
} from "./EndToEndKit.ts";
import type { Reply } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const SCOPE_LIMIT = testLimit(60_000);

const ROUTE_LIMIT = testLimit(120_000);

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, ...IDENTITY },
  }).trim();

const write = (root: string, name: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), text);
};

const commit = (root: string, message: string) => {
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", message);

  return CommitId.make(git(root, "rev-parse", "HEAD"));
};

const emptyRepo = (dir: string, branch = "main"): string => {
  const root = path.join(dir, "repo");

  mkdirSync(root, { recursive: true });
  git(root, "init", "--quiet", "--initial-branch", branch);

  return root;
};

const featureRepo = (dir: string) => {
  const root = emptyRepo(dir);

  write(root, "src/beds.ts", "bed 0\nbed 1\n");
  write(root, "notes.txt", "note 0\n");
  const start = commit(root, "Plant the beds");

  git(root, "switch", "--quiet", "-c", "feature");
  write(root, "src/beds.ts", "bed 0\nbed 1\nbed 2\n");
  const beds = commit(root, "Add a third bed");
  write(root, "notes.txt", "note 0\nnote 1\n");
  const notes = commit(root, "Note the third bed");

  git(root, "switch", "--quiet", "main");
  write(root, "shed.txt", "rake\n");
  const shed = commit(root, "Build a shed on main");
  git(root, "switch", "--quiet", "feature");

  return { root, start, beds, notes, shed };
};

const manyCommits = (root: string, count: number) => {
  const stream = Array.from({ length: count }, (_, index) => {
    const body = `row ${String(index)}\n`;
    const message = `Row ${String(index)}`;

    return [
      "commit refs/heads/feature",
      `committer Test <test@example.invalid> ${String(1_700_000_000 + index)} +0000`,
      `data ${String(Buffer.byteLength(message))}`,
      message,
      `M 100644 inline rows.txt`,
      `data ${String(Buffer.byteLength(body))}`,
      body,
    ].join("\n");
  }).join("\n");

  execFileSync("git", ["fast-import", "--quiet"], {
    cwd: root,
    input: `${stream}\n`,
  });
  git(root, "branch", "main", `feature~${String(count - 1)}`);
  git(root, "switch", "--quiet", "feature");
};

const shown = (summary: Summary) =>
  summary._tag === "Shown"
    ? Option.some(summary)
    : Option.none<Extract<Summary, { readonly _tag: "Shown" }>>();

const paths = (summary: Summary) =>
  Option.match(shown(summary), {
    onNone: () => [summary._tag],
    onSome: ({ files }) => files.map((file) => file.path),
  });

const subjects = (list: CommitList) =>
  list._tag === "Listed"
    ? list.commits.map((entry) => entry.subject)
    : [list.reason];

const reasonOf = <A, R>(
  effect: Effect.Effect<A, { readonly reason: string }, R>
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((failure) => failure.reason)
  );

const run = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  effect.pipe(Effect.provide(NodeServices.layer));

describe("the branch scope", () => {
  it.live(
    "lists what the branch changed since it left its base, from the default branch or the worktree's base",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-review-branch-");
        const repo = featureRepo(dir);
        const byDefault = yield* run(
          branchSummary(repo.root, Option.none(), false)
        );
        const byWorktreeBase = yield* run(
          branchSummary(repo.root, Option.some("main"), false)
        );
        const inSrc = yield* run(
          branchSummary(path.join(repo.root, "src"), Option.none(), false)
        );

        expect({
          source: Option.map(shown(byDefault), (summary) => summary.source),
          files: Option.map(shown(byDefault), (summary) => summary.files),
          sameWithBase: byWorktreeBase,
          inSrc: paths(inSrc),
        }).toStrictEqual({
          source: Option.some({
            _tag: "Branch",
            branch: "feature",
            base: "main",
            from: repo.start,
            to: repo.notes,
          }),
          files: Option.some([
            {
              path: "notes.txt",
              kind: "text",
              added: Option.some(1),
              removed: Option.some(0),
            },
            {
              path: "src/beds.ts",
              kind: "text",
              added: Option.some(1),
              removed: Option.some(0),
            },
          ]),
          sameWithBase: byDefault,
          inSrc: ["beds.ts"],
        });
      }).pipe(Effect.scoped),
    SCOPE_LIMIT
  );

  it.live(
    "says why there is nothing to compare in a repository with no commit, on a detached HEAD, on the base itself and with no base",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-review-nothing-");
        const unborn = emptyRepo(path.join(dir, "unborn"));
        const repo = featureRepo(path.join(dir, "feature"));
        const lone = emptyRepo(path.join(dir, "lone"), "work");

        write(lone, "a.txt", "a\n");
        commit(lone, "Start work");

        const noCommit = yield* run(
          branchSummary(unborn, Option.none(), false)
        );
        const noCommitList = yield* run(commitList(unborn, Option.none()));
        const noBase = yield* run(branchSummary(lone, Option.none(), false));
        const missingBase = yield* run(
          branchSummary(repo.root, Option.some("gone"), false)
        );

        git(repo.root, "switch", "--quiet", "main");
        const onBase = yield* run(
          branchSummary(repo.root, Option.none(), false)
        );
        const onBaseList = yield* run(commitList(repo.root, Option.none()));

        git(repo.root, "switch", "--quiet", "--detach", repo.beds);
        const detached = yield* run(
          branchSummary(repo.root, Option.none(), false)
        );
        const detachedList = yield* run(commitList(repo.root, Option.none()));

        expect({
          noCommit,
          noCommitList,
          noBase,
          missingBase,
          onBase,
          detached,
          onBaseList: subjects(onBaseList),
          detachedList: subjects(detachedList),
        }).toStrictEqual({
          noCommit: {
            _tag: "Unavailable",
            reason: "no_commit",
            branch: Option.none(),
            base: Option.none(),
          },
          noCommitList: {
            _tag: "Unavailable",
            reason: "no_commit",
            branch: Option.none(),
            base: Option.none(),
          },
          noBase: {
            _tag: "Unavailable",
            reason: "no_base",
            branch: Option.some("work"),
            base: Option.none(),
          },
          missingBase: {
            _tag: "Unavailable",
            reason: "no_base",
            branch: Option.some("feature"),
            base: Option.some("gone"),
          },
          onBase: {
            _tag: "Unavailable",
            reason: "on_base",
            branch: Option.some("main"),
            base: Option.some("main"),
          },
          detached: {
            _tag: "Unavailable",
            reason: "detached",
            branch: Option.none(),
            base: Option.none(),
          },
          onBaseList: ["on_base"],
          detachedList: ["detached"],
        });
      }).pipe(Effect.scoped),
    SCOPE_LIMIT
  );
});

describe("the commit list", () => {
  it.live(
    "lists the branch's newest hundred commits since its base that touch the folder, newest first, and says when there are more",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-review-commits-");
        const root = emptyRepo(dir);

        manyCommits(root, REVIEW_COMMIT_LIMIT + 6);

        const listed = yield* run(commitList(root, Option.none()));
        const feature = featureRepo(path.join(dir, "feature"));
        const inSrc = yield* run(
          commitList(path.join(feature.root, "src"), Option.none())
        );
        expect({
          count: listed._tag === "Listed" ? listed.commits.length : 0,
          truncated: listed._tag === "Listed" && listed.truncated,
          newest: subjects(listed).slice(0, 2),
          oldestShown: subjects(listed).at(-1),
          newestAt:
            listed._tag === "Listed"
              ? listed.commits[0]?.at.epochMilliseconds
              : 0,
          inSrc: subjects(inSrc),
          inSrcTruncated: inSrc._tag === "Listed" && inSrc.truncated,
        }).toStrictEqual({
          count: REVIEW_COMMIT_LIMIT,
          truncated: true,
          newest: ["Row 105", "Row 104"],
          oldestShown: "Row 6",
          newestAt: (1_700_000_000 + 105) * 1000,
          inSrc: ["Add a third bed"],
          inSrcTruncated: false,
        });
      }).pipe(Effect.scoped),
    SCOPE_LIMIT
  );
});

describe("the commit scope", () => {
  it.live(
    "lists one commit's files and serves a file's patch, the root commit against nothing",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-review-commit-");
        const repo = featureRepo(dir);
        const notes = yield* run(commitSummary(repo.root, repo.notes, false));
        const first = yield* run(commitSummary(repo.root, repo.start, false));
        const patch = yield* run(
          reviewPatch(
            repo.root,
            { _tag: "Commit", sha: repo.beds },
            Option.none(),
            false,
            "src/beds.ts"
          )
        );
        const rootPatch = yield* run(
          reviewPatch(
            repo.root,
            { _tag: "Commit", sha: repo.start },
            Option.none(),
            false,
            "notes.txt"
          )
        );
        const pinned = yield* run(
          reviewPatch(
            repo.root,
            {
              _tag: "Branch",
              pins: Option.some({ from: repo.start, to: repo.notes }),
            },
            Option.none(),
            false,
            "notes.txt"
          )
        );

        expect({
          notes: Option.map(shown(notes), (summary) => summary.source),
          notesFiles: paths(notes),
          first: Option.map(shown(first), (summary) => [
            summary.source._tag === "Commit" && summary.source.parent,
            summary.files.map((file) => file.path),
          ]),
          patch: patch.patch
            .split("\n")
            .filter((line) => /^[+-][^+-]/u.test(line)),
          rootPatch: rootPatch.patch
            .split("\n")
            .filter((line) => line.startsWith("+") || line.startsWith("-")),
          pinned: pinned.patch.includes("+note 1"),
        }).toStrictEqual({
          notes: Option.some({
            _tag: "Commit",
            sha: repo.notes,
            subject: "Note the third bed",
            parent: Option.some(repo.beds),
          }),
          notesFiles: ["notes.txt"],
          first: Option.some([Option.none(), ["notes.txt", "src/beds.ts"]]),
          patch: ["+bed 2"],
          rootPatch: ["--- /dev/null", "+++ b/notes.txt", "+note 0"],
          pinned: true,
        });
      }).pipe(Effect.scoped),
    SCOPE_LIMIT
  );

  it.live(
    "refuses a path outside the folder and a commit or branch range outside the folder's history",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-review-refuse-");
        const repo = featureRepo(dir);
        const outside = yield* run(
          reasonOf(
            reviewPatch(
              repo.root,
              { _tag: "Commit", sha: repo.beds },
              Option.none(),
              false,
              "../outside.txt"
            )
          )
        );
        const absolute = yield* run(
          reasonOf(
            reviewPatch(
              repo.root,
              { _tag: "Commit", sha: repo.beds },
              Option.none(),
              false,
              path.join(dir, "outside.txt")
            )
          )
        );
        const otherBranch = yield* run(
          reasonOf(commitSummary(repo.root, repo.shed, false))
        );
        const pinnedOff = yield* run(
          reasonOf(
            reviewPatch(
              repo.root,
              {
                _tag: "Branch",
                pins: Option.some({ from: repo.start, to: repo.shed }),
              },
              Option.none(),
              false,
              "shed.txt"
            )
          )
        );
        const unknown = yield* run(
          reasonOf(
            commitSummary(repo.root, CommitId.make("0".repeat(40)), false)
          )
        );

        expect({
          outside,
          absolute,
          otherBranch,
          pinnedOff,
          unknown,
        }).toStrictEqual({
          outside: "outside_folder",
          absolute: "outside_folder",
          otherBranch: "bad_request",
          pinnedOff: "bad_request",
          unknown: "bad_request",
        });
      }).pipe(Effect.scoped),
    SCOPE_LIMIT
  );
});

const IDS = {
  projectId: ProjectId.make("p-e2e-review"),
  threadId: ThreadId.make("t-e2e-review"),
};

const decodeReview = Schema.decodeUnknownOption(ReviewSummary);

const decodeCommits = Schema.decodeUnknownOption(CommitList);

const decodePatch = Schema.decodeUnknownOption(FilePatch);

const codeOf = (reply: Reply): unknown =>
  Predicate.hasProperty(reply.body, "code") ? reply.body.code : undefined;

describe("the changes route's review scopes", () => {
  it.live(
    "serves the branch, the commit list and a commit's patch for a project thread, and refuses what is outside its folder",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-review-");
        const repo = featureRepo(dir);
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Review laptop");
        const changes = `${brain.server.baseUrl}/api/threads/${IDS.threadId}/changes`;
        const get = (query: string) =>
          send(`${changes}${query}`, { headers: bearer(device.token) });

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId: IDS.projectId,
              title: Title.make("Review"),
              root: repo.root,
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
          })
        );

        const branch = yield* get("?scope=branch");
        const commits = yield* get("?scope=commits");
        const one = yield* get(`?scope=commit&sha=${repo.beds}`);
        const patch = yield* get(
          `?scope=commit&sha=${repo.beds}&path=src%2Fbeds.ts`
        );
        const outside = yield* get(
          `?scope=commit&sha=${repo.beds}&path=..%2Fsecret.txt`
        );
        const otherBranch = yield* get(`?scope=commit&sha=${repo.shed}`);
        const badScope = yield* get("?scope=everything");
        const badSha = yield* get("?scope=commit&sha=HEAD");

        expect({
          branch: Option.map(decodeReview(branch.body), paths),
          commits: Option.map(decodeCommits(commits.body), (list) =>
            list._tag === "Listed"
              ? list.commits.map((entry) => entry.subject)
              : []
          ),
          one: Option.map(decodeReview(one.body), paths),
          patch: Option.map(decodePatch(patch.body), (file) =>
            file.patch.includes("+bed 2")
          ),
          outside: [outside.status, codeOf(outside)],
          otherBranch: [otherBranch.status, codeOf(otherBranch)],
          badScope: badScope.status,
          badSha: badSha.status,
        }).toStrictEqual({
          branch: Option.some(["notes.txt", "src/beds.ts"]),
          commits: Option.some(["Note the third bed", "Add a third bed"]),
          one: Option.some(["src/beds.ts"]),
          patch: Option.some(true),
          outside: [403, "outside_folder"],
          otherBranch: [400, "bad_request"],
          badScope: 400,
          badSha: 400,
        });
      }).pipe(Effect.scoped),
    ROUTE_LIMIT
  );
});
