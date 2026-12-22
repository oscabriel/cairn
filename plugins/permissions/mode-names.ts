import type { PermissionMode } from "./modes.ts";

export const MODE_NAMES = {
  "full-access": { name: "fullAccess", note: "fullAccessNote" },
  "auto-accept-edits": { name: "autoAcceptEdits", note: "autoAcceptEditsNote" },
  supervised: { name: "supervised", note: "supervisedNote" },
  "read-only": { name: "readOnly", note: "readOnlyNote" },
} as const satisfies Record<
  PermissionMode,
  { readonly name: string; readonly note: string }
>;
