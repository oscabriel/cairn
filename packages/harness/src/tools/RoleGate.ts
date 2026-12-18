import { HTML_PREVIEW_TOOL, HTML_RENDER_TOOL } from "@cairn/domain/HtmlRender";
import { TODO_WRITE_TOOL } from "@cairn/domain/PlanTools";
import {
  DELEGATED_TOOLS,
  DELEGATING_TOOLS,
  GOAL_TOOLS,
  SCHEDULE_TOOLS,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STATUS_TOOL,
  SUBAGENT_TOOLS,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import { THREAD_READ_TOOLS } from "@cairn/domain/ThreadReadTools";
import type { ThreadRole } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import type {
  AgentState,
  Extension,
  HookApi,
  ToolDiagnostic,
  ToolExecutionResult,
  ToolHookCall,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { Array as Arr, Option } from "effect";

import { NODE_TOOLS } from "../codemode/Prelude.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import type { ThreadBinding } from "../pi/ThreadDoc.ts";
import {
  BASH,
  EDIT_FILE,
  GLOB,
  GREP,
  READ_FILE,
  WRITE_FILE,
} from "./CodingTools.ts";
import { REQUEST_SECRET_TOOL } from "./SecretTools.ts";

export const ROLE_GATE_EXTENSION = "cairn.role-gate";

export const TOOL_UNAVAILABLE_CODE = "tool_unavailable";

export const PROJECT_WORK_TOOLS: ReadonlyArray<string> = [
  READ_FILE,
  WRITE_FILE,
  EDIT_FILE,
  BASH,
  GLOB,
  GREP,
];

export const PROJECT_THREAD_TOOLS: ReadonlySet<string> = new Set([
  ...DELEGATING_TOOLS,
  TODO_WRITE_TOOL,
  CODEMODE_TOOL_NAME,
  ...NODE_TOOLS,
  ...THREAD_READ_TOOLS,
  HTML_PREVIEW_TOOL,
  HTML_RENDER_TOOL,
  REQUEST_SECRET_TOOL,
]);

const HIDDEN_TOOLS: Readonly<Record<ThreadRole, ReadonlyArray<string>>> = {
  project: DELEGATED_TOOLS,
  scratch: [...DELEGATED_TOOLS, ...SCHEDULE_TOOLS, ...GOAL_TOOLS],
  subagent: DELEGATING_TOOLS,
  workflow_node: DELEGATING_TOOLS,
  judge: [...SUBAGENT_TOOLS, REQUEST_SECRET_TOOL, ...THREAD_READ_TOOLS],
};

const ROLE_HIDDEN_TOOLS: ReadonlySet<string> = new Set(
  Object.values(HIDDEN_TOOLS).flat()
);

export const hiddenToolsOf = (role: ThreadRole): ReadonlyArray<string> =>
  HIDDEN_TOOLS[role];

export const PROJECT_ENABLED_TOOLS: ReadonlyArray<string> = [
  ...PROJECT_THREAD_TOOLS,
].filter((name) => !HIDDEN_TOOLS.project.includes(name));

export const isProjectThread = (role: Option.Option<ThreadRole>): boolean =>
  Option.contains(role, "project");

export const confinedToProject = (
  binding: Pick<ThreadBinding, "role" | "roleInvalid">
): boolean => binding.roleInvalid || isProjectThread(binding.role);

export const roleRefusalText = (toolName: string): string =>
  `Not available in a project thread: ${toolName}. Project work belongs to a subagent, however small: reading files, running commands, editing, research and checks. Start one with ${SUBAGENT_SPAWN_TOOL} and put what to read, run or check in its brief. Answer from this thread's record when you can: the conversation, settlement notes, ${SUBAGENT_STATUS_TOOL}, ${WORKFLOW_STATUS_TOOL} and the thread reading tools.`;

export const roleRefusalOf = (
  binding: Pick<ThreadBinding, "role" | "roleInvalid">,
  toolName: string
): Option.Option<string> =>
  confinedToProject(binding) && !PROJECT_THREAD_TOOLS.has(toolName)
    ? Option.some(roleRefusalText(toolName))
    : Option.none();

const sameNames = (
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string>
): boolean =>
  left !== undefined &&
  left.length === right.length &&
  left.every((name, index) => name === right[index]);

const scopeModelTools = (agent: AgentState, role: ThreadRole): boolean => {
  const hidden = hiddenToolsOf(role);
  const current = agent.modelTools;

  if (Arr.isArray(current)) {
    const offered = current.filter((name) => !hidden.includes(name));

    if (offered.length === current.length) {
      return false;
    }

    agent.modelTools = offered;

    return true;
  }

  const remove = [
    ...(current?.remove ?? []).filter((name) => !ROLE_HIDDEN_TOOLS.has(name)),
    ...hidden,
  ];

  if (sameNames(current?.remove, remove)) {
    return false;
  }

  agent.modelTools =
    current?.add === undefined ? { remove } : { remove, add: [...current.add] };

  return true;
};

const enableProjectTools = (agent: AgentState): boolean => {
  const current = agent.tools;

  if (Arr.isArray(current) && sameNames(current, PROJECT_ENABLED_TOOLS)) {
    return false;
  }

  agent.tools = [...PROJECT_ENABLED_TOOLS];

  return true;
};

const enableEveryTool = (agent: AgentState): boolean => {
  const current = agent.tools;

  if (current === undefined) {
    return false;
  }

  if (Arr.isArray(current)) {
    delete agent.tools;

    return true;
  }

  const remove = current.remove.filter(
    (name) => !PROJECT_WORK_TOOLS.includes(name)
  );

  if (remove.length === current.remove.length) {
    return false;
  }

  if (remove.length === 0) {
    delete agent.tools;
  } else {
    agent.tools = { remove };
  }

  return true;
};

const scopeEnabledTools = (agent: AgentState, role: ThreadRole): boolean =>
  role === "project" ? enableProjectTools(agent) : enableEveryTool(agent);

export const scopeRoleTools = (
  agent: AgentState,
  role: ThreadRole
): boolean => {
  const offered = scopeModelTools(agent, role);
  const enabled = scopeEnabledTools(agent, role);

  return offered || enabled;
};

const gateRole = async (
  call: ToolHookCall,
  api: HookApi,
  context: ChordContext
): Promise<{ readonly block: string } | undefined> => {
  if (PROJECT_THREAD_TOOLS.has(call.name)) {
    return undefined;
  }

  const binding = await readThreadBinding(api, api.conversationId, context);

  return Option.getOrUndefined(
    Option.map(roleRefusalOf(binding, call.name), (block) => ({ block }))
  );
};

const isUnavailable = (diagnostic: ToolDiagnostic): boolean =>
  diagnostic.code === TOOL_UNAVAILABLE_CODE;

const steerUnavailable = async (
  call: ToolHookCall,
  result: ToolExecutionResult,
  api: HookApi,
  context: ChordContext
): Promise<ToolExecutionResult | undefined> => {
  const diagnostics = result.diagnostics ?? [];

  if (
    result.isError !== true ||
    PROJECT_THREAD_TOOLS.has(call.name) ||
    !diagnostics.some(isUnavailable)
  ) {
    return undefined;
  }

  const binding = await readThreadBinding(api, api.conversationId, context);

  return Option.getOrUndefined(
    Option.map(roleRefusalOf(binding, call.name), (message) => ({
      ...result,
      diagnostics: diagnostics.map((diagnostic) =>
        isUnavailable(diagnostic) ? { ...diagnostic, message } : diagnostic
      ),
    }))
  );
};

export const roleGateExtension: Extension = defineExtension({
  name: ROLE_GATE_EXTENSION,
  hooks: [
    hook(ToolTask, {
      beforeTool: async (call, api, context) =>
        await gateRole(call, api, context),
      afterTool: async (call, result, api, context) =>
        await steerUnavailable(call, result, api, context),
    }),
  ],
});
