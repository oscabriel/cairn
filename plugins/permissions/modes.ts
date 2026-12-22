export const PERMISSION_MODES = [
  "full-access",
  "auto-accept-edits",
  "supervised",
  "read-only",
] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export type ToolAction = "read" | "edit" | "act";

export type Verdict = "allow" | "ask" | "refuse";

const VERDICTS: Readonly<
  Record<PermissionMode, Readonly<Record<ToolAction, Verdict>>>
> = {
  "full-access": { read: "allow", edit: "allow", act: "allow" },
  "auto-accept-edits": { read: "allow", edit: "allow", act: "ask" },
  supervised: { read: "allow", edit: "ask", act: "ask" },
  "read-only": { read: "allow", edit: "refuse", act: "refuse" },
};

const EDIT_TOOLS: ReadonlySet<string> = new Set([
  "write",
  "edit",
  "pi__canvas__board__make",
  "pi__canvas__board__draw",
  "pi__canvas__board__change",
  "pi__canvas__board__erase",
  "pi__html_widgets__widget__make",
  "pi__html_widgets__widget__write",
  "pi__html_widgets__widget__edit",
  "pi__markdown_documents__document__make",
  "pi__markdown_documents__document__write",
  "pi__markdown_documents__document__edit",
]);

const READ_TOOLS: ReadonlySet<string> = new Set([
  "codemode",
  "read",
  "cairn__goals__tools__propose",
  "cairn__goals__tools__read",
  "cairn__schedules__schedule__read",
  "pi__agent_to_agent__messages__inbox",
  "pi__agent_to_agent__messages__list",
  "pi__canvas__board__read",
  "pi__canvas__board__view",
  "pi__context__tools__read",
  "pi__context__tools__search",
  "pi__control__plugins__errors",
  "pi__control__plugins__list",
  "pi__control__plugins__sources",
  "pi__docs__tools__list",
  "pi__docs__tools__read",
  "pi__html_widgets__widget__errors",
  "pi__html_widgets__widget__frames",
  "pi__html_widgets__widget__read",
  "pi__html_widgets__widget__state",
  "pi__markdown_documents__document__read",
  "pi__model_tools__tools__models",
  "pi__ports__forwards__list",
  "pi__prompt__instructions__read",
  "pi__providers__model_provider__models",
  "pi__subagents__tools__answer",
  "pi__subagents__tools__list",
  "pi__subagents__tools__send",
  "pi__subagents__tools__spawn",
  "pi__subagents__tools__stop",
  "pi__subagents__tools__update",
  "pi__terminals__tools__capture",
  "pi__terminals__tools__list",
  "pi__terminals__tools__read",
  "pi__things__workspace__archived",
  "pi__things__workspace__ask",
  "pi__things__workspace__candidates",
  "pi__things__workspace__group",
  "pi__things__workspace__groups",
  "pi__things__workspace__invites",
  "pi__things__workspace__open",
  "pi__things__workspace__preview_invite",
  "pi__things__workspace__preview_move",
  "pi__things__workspace__preview_private",
  "pi__things__workspace__request",
  "pi__things__workspace__request_schema",
  "pi__things__workspace__requests",
  "pi__things__workspace__roles",
  "pi__things__workspace__things",
  "pi__things__workspace__withdraw",
  "pi__things__workspace__workspaces",
  "pi__vcs__tools__comments",
  "reply",
]);

const READS_SETTINGS = /^pi__[a-z_]+__config$/u;

export const actionOf = (tool: string): ToolAction => {
  if (READ_TOOLS.has(tool) || READS_SETTINGS.test(tool)) {
    return "read";
  }

  return EDIT_TOOLS.has(tool) ? "edit" : "act";
};

export const verdictOf = (mode: PermissionMode, tool: string): Verdict =>
  VERDICTS[mode][actionOf(tool)];
