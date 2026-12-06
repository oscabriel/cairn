import path from "node:path";

import { ThreadId } from "@cairn/protocol/Ids";
import { Effect, FileSystem, Layer, Option } from "effect";

import { ServerConfig } from "../Config.ts";
import { Database } from "../db/Database.ts";
import { migrations } from "../db/Migrations.ts";
import { ChildWorkspaces0012 } from "../db/migrations/0012ChildWorkspaces.ts";
import { Git } from "../git/Git.ts";
import { Worktrees } from "../projects/Worktrees.ts";
import { COMMIT_OPTIONS } from "../threads/ThreadsTestKit.ts";
import { ChildWorkspaces } from "./ChildWorkspaces.ts";
import { ChildWorkspaceStore } from "./ChildWorkspaceStore.ts";

export const testMigrations = {
  ...migrations,
  "0012_ChildWorkspaces": ChildWorkspaces0012,
};

export const workspacesAt = (dataDir: string) =>
  ChildWorkspaces.layerNoDeps.pipe(
    Layer.provideMerge(ChildWorkspaceStore.layerNoDeps),
    Layer.provideMerge(Worktrees.layerNoDeps),
    Layer.provide(
      Database.layer({
        filename: path.join(dataDir, "cairn.sqlite"),
        migrations: testMigrations,
      })
    ),
    Layer.provide(ServerConfig.layerWith({ dataDir }))
  );

export const thread = (n: number) =>
  ThreadId.make(
    `0190f0c0-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`
  );

export const gitIn = (cwd: string, args: ReadonlyArray<string>) =>
  Git.use((git) => git.stdout("test", cwd, [...COMMIT_OPTIONS, ...args]));

export const makeRepo = Effect.fn("ChildWorkspacesTestKit.makeRepo")(function* (
  dir: string
) {
  const fs = yield* FileSystem.FileSystem;
  const repo = path.join(dir, "repo");

  yield* gitIn(dir, ["init", "--quiet", "-b", "main", repo]);
  yield* fs.writeFileString(path.join(repo, "README.md"), "hello\n");
  yield* gitIn(repo, ["add", "README.md"]);
  yield* gitIn(repo, ["commit", "--quiet", "-m", "init"]);

  return repo;
});

export const commitFile = Effect.fn("ChildWorkspacesTestKit.commitFile")(
  function* (cwd: string, file: string, text: string) {
    const fs = yield* FileSystem.FileSystem;

    yield* fs.writeFileString(path.join(cwd, file), text);
    yield* gitIn(cwd, ["add", file]);
    yield* gitIn(cwd, ["commit", "--quiet", "-m", `add ${file}`]);

    return (yield* gitIn(cwd, ["rev-parse", "HEAD"])).trim();
  }
);

export const hasBranch = (repo: string, branch: string) =>
  Git.use((git) =>
    git.run("test", repo, [
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ])
  ).pipe(Effect.map((result) => result.exitCode === 0));

export const cairnWorktrees = Effect.fn(
  "ChildWorkspacesTestKit.cairnWorktrees"
)(function* (repo: string, dataDir: string) {
  const worktrees = yield* Worktrees;
  const own = `${path.join(dataDir, "worktrees")}${path.sep}`;

  return (yield* worktrees.list(repo))
    .map((entry) => path.resolve(entry.path))
    .filter((entry) => entry.startsWith(own));
});

export const orphansOf = Effect.fn("ChildWorkspacesTestKit.orphansOf")(
  function* (repo: string, dataDir: string) {
    const store = yield* ChildWorkspaceStore;
    const rows = yield* store.listOpen;
    const listed = yield* cairnWorktrees(repo, dataDir);

    const branches = (yield* gitIn(repo, [
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads/cairn",
      "refs/heads/cairn-sub-*",
    ]))
      .split("\n")
      .filter((name) => name !== "");

    return [
      ...listed.filter(
        (entry) => !rows.some((row) => path.resolve(row.worktreePath) === entry)
      ),
      ...branches.filter((name) => !rows.some((row) => row.branch === name)),
    ];
  }
);

export const exists = (file: string) =>
  FileSystem.FileSystem.use((fs) => fs.exists(file)).pipe(
    Effect.orElseSucceed(() => false)
  );

export const rowOf = (child: ThreadId) =>
  ChildWorkspaces.use((workspaces) => workspaces.get(child)).pipe(
    Effect.map(Option.getOrThrow)
  );
