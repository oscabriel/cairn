import type { PermissionMode, Permissions } from "@cairn/domain/Types";
import { Schema } from "effect";

export const ToolAction = Schema.Literals(["read", "edit", "execute"]);

export type ToolAction = typeof ToolAction.Type;

export interface GatedToolSpec {
  readonly action: ToolAction;
  summarize(args: unknown): string;
}

export type GatedTools = ReadonlyMap<string, GatedToolSpec>;

export const modeAutoRuns = (
  mode: PermissionMode,
  action: ToolAction
): boolean =>
  action === "read" ||
  mode === "full-access" ||
  (action === "edit" && mode !== "approval-required");

export const callNeedsApproval = (
  permissions: Permissions,
  toolName: string,
  action: ToolAction
): boolean =>
  !modeAutoRuns(permissions.mode, action) &&
  !permissions.allow.includes(toolName);
