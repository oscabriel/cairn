import { NewWorktreeWorkspace, RootWorkspace } from "@cairn/protocol/Launch";
import type { WorkspaceStrategy } from "@cairn/protocol/Launch";
import type { Branch } from "@cairn/protocol/Projects";
import { Array, Option, Order, Schema } from "effect";

export const EnvMode = Schema.Literals(["local", "worktree"]);

export type EnvMode = typeof EnvMode.Type;

export const resolveEnvModeLabel = (mode: EnvMode): string =>
  mode === "worktree" ? "New worktree" : "Current checkout";

export const resolveLockedWorkspaceLabel = (
  worktreePath: Option.Option<string>,
  mode: EnvMode
): string => {
  if (Option.isSome(worktreePath)) {
    return "Worktree";
  }

  return mode === "worktree"
    ? resolveEnvModeLabel("worktree")
    : "Local checkout";
};

export const resolveBranchLabel = (
  chosen: Option.Option<string>,
  current: Option.Option<string>
): Option.Option<string> => Option.orElse(chosen, () => current);

const branchOrder = (current: Option.Option<string>): Order.Order<Branch> =>
  Order.combineAll([
    Order.mapInput(Order.flip(Order.Boolean), (branch: Branch) =>
      Option.contains(current, branch.name)
    ),
    Order.mapInput(
      Order.flip(Order.Boolean),
      (branch: Branch) => branch.isDefault
    ),
    Order.mapInput(Order.Boolean, (branch: Branch) => branch.isRemote),
    Order.mapInput(Order.String, (branch: Branch) => branch.name),
  ]);

export const filterBranches = (
  branches: ReadonlyArray<Branch>,
  current: Option.Option<string>,
  query: string
): ReadonlyArray<Branch> => {
  const needle = query.trim().toLowerCase();

  return Array.sort(
    Array.filter(
      branches,
      (branch) =>
        needle.length === 0 || branch.name.toLowerCase().includes(needle)
    ),
    branchOrder(current)
  );
};

export const workspaceStrategy = (
  mode: EnvMode,
  baseBranch: Option.Option<string>,
  current: Option.Option<string>
): WorkspaceStrategy => {
  if (mode === "local") {
    return RootWorkspace.make({ branch: Option.none() });
  }

  return NewWorktreeWorkspace.make({
    baseRef: Option.getOrElse(
      resolveBranchLabel(baseBranch, current),
      () => "HEAD"
    ),
    branch: Option.none(),
    startFromOrigin: false,
  });
};
