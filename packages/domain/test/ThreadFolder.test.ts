import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";

import { ThreadId } from "../src/Ids.ts";
import {
  BranchName,
  threadFolderOf,
  workspaceFolderOf,
  WorkspacePath,
} from "../src/Types.ts";
import type { RelationToParent, LocalWorkspace } from "../src/Types.ts";

const ROOT = Option.some("/project");

const PARENT = ThreadId.make("t-parent");

const workspacesAt = (
  at: Option.Option<string>
): Readonly<Record<LocalWorkspace["_tag"], LocalWorkspace>> => {
  const path = Option.map(at, (found) => WorkspacePath.make(found));

  return {
    ProjectCheckout: { _tag: "ProjectCheckout", branch: Option.none(), path },
    GitWorktree: {
      _tag: "GitWorktree",
      baseRef: BranchName.make("main"),
      branch: Option.none(),
      path,
    },
    ScratchDir: { _tag: "ScratchDir", path },
  };
};

const workspaceFoldersAt = (
  at: Option.Option<string>,
  projectRoot: Option.Option<string>
) =>
  Object.values(workspacesAt(at)).map((workspace) => [
    workspace._tag,
    workspaceFolderOf(workspace, projectRoot),
  ]);

const threadFoldersAt = (
  relation: Option.Option<RelationToParent>,
  at: Option.Option<string>
) =>
  Object.values(workspacesAt(at)).map((workspace) => [
    workspace._tag,
    threadFolderOf(
      {
        lineage: Option.map(relation, (found) => ({
          parentThreadId: PARENT,
          rootThreadId: PARENT,
          relation: found,
        })),
        workspace,
      },
      ROOT
    ),
  ]);

describe("the folder of a workspace", () => {
  it("is the recorded path of any workspace, whatever the project's root", () => {
    const recorded = Option.some("/recorded");

    for (const root of [ROOT, Option.none()]) {
      expect(workspaceFoldersAt(recorded, root)).toStrictEqual([
        ["ProjectCheckout", recorded],
        ["GitWorktree", recorded],
        ["ScratchDir", recorded],
      ]);
    }
  });

  it("is the project's root with no path only for a project checkout", () => {
    expect(workspaceFoldersAt(Option.none(), ROOT)).toStrictEqual([
      ["ProjectCheckout", ROOT],
      ["GitWorktree", Option.none()],
      ["ScratchDir", Option.none()],
    ]);
    expect(workspaceFoldersAt(Option.none(), Option.none())).toStrictEqual([
      ["ProjectCheckout", Option.none()],
      ["GitWorktree", Option.none()],
      ["ScratchDir", Option.none()],
    ]);
  });
});

describe("the folder of a thread", () => {
  it("is none for a subagent whose workspace names no path, and its workspace's for any other thread", () => {
    const none = [
      ["ProjectCheckout", Option.none()],
      ["GitWorktree", Option.none()],
      ["ScratchDir", Option.none()],
    ];
    const ofCheckout = [["ProjectCheckout", ROOT], ...none.slice(1)];

    expect(
      threadFoldersAt(Option.some("subagent"), Option.none())
    ).toStrictEqual(none);

    for (const relation of [
      Option.none(),
      Option.some("workflow_node" as const),
      Option.some("judge" as const),
    ]) {
      expect(threadFoldersAt(relation, Option.none())).toStrictEqual(
        ofCheckout
      );
    }
  });

  it("is the path a subagent's workspace names", () => {
    const recorded = Option.some("/recorded");

    expect(threadFoldersAt(Option.some("subagent"), recorded)).toStrictEqual([
      ["ProjectCheckout", recorded],
      ["GitWorktree", recorded],
      ["ScratchDir", recorded],
    ]);
  });
});
