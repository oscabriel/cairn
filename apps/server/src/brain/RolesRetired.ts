import { GOAL_DOCUMENT } from "@cairn/protocol/Policy";
import { SUBAGENTS_DOCUMENT } from "@cairn/protocol/Subagents";
import { WORKFLOWS_DOCUMENT } from "@cairn/protocol/Workflows";
import { copyJson } from "@earendil-works/chord/json";
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-durable";
import { Predicate } from "effect";

import type { GoalState } from "../verdicts/GoalDocs.ts";
import type { ApprovalsState } from "./CairnDocs.ts";
import type { SubagentsState } from "./SubagentDocs.ts";
import type { WorkflowsState } from "./WorkflowsDoc.ts";

const isObject = (value: JsonValue | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const copyOf = (value: JsonObject): JsonObject => {
  const copied = copyJson(value);

  return isObject(copied) ? copied : {};
};

const isRoleName = (value: JsonValue | undefined): boolean =>
  Predicate.isString(value) && value.trim().startsWith("@");

const specOrNone = (value: JsonValue | undefined): JsonValue =>
  value === undefined || isRoleName(value) ? null : value;

const objectsOf = (value: JsonValue | undefined): ReadonlyArray<JsonObject> =>
  isObject(value) ? Object.values(value).filter(isObject) : [];

const arrayObjectsOf = (
  value: JsonValue | undefined
): ReadonlyArray<JsonObject> =>
  Array.isArray(value) ? value.filter(isObject) : [];

const retireJudge = (judge: JsonValue | undefined) => {
  if (isObject(judge) && judge.kind === "model") {
    judge.spec = specOrNone(judge.spec);
  }
};

const retireEnvelope = (envelope: JsonValue | undefined) => {
  if (!isObject(envelope) || !Object.hasOwn(envelope, "roles")) {
    return;
  }

  const { roles } = envelope;

  delete envelope.roles;
  envelope.models = arrayObjectsOf(roles).filter(
    (entry) => !isRoleName(entry.spec)
  );
};

const refSpecOf = (model: JsonValue | undefined): JsonValue =>
  isObject(model) &&
  Predicate.isString(model.provider) &&
  Predicate.isString(model.modelId)
    ? `${model.provider}/${model.modelId}`
    : null;

const retireBrief = (brief: JsonObject) => {
  if (Object.hasOwn(brief, "role")) {
    const named = specOrNone(brief.role);

    delete brief.role;
    brief.model = named ?? refSpecOf(brief.model);
  }

  delete brief.roleOverrides;

  for (const criterion of arrayObjectsOf(brief.doneWhen)) {
    retireJudge(criterion.judge);
  }
};

const retireLaunch = (launch: JsonObject) => {
  retireEnvelope(launch.envelope);
  delete launch.roleOverrides;

  if (Array.isArray(launch.callSites)) {
    launch.callSites = launch.callSites.filter(
      (site) => !(isObject(site) && isRoleName(site.spec))
    );
  }
};

const retirePayload = (payload: JsonValue | undefined) => {
  if (!isObject(payload)) {
    return;
  }

  if (payload.type === "brief") {
    retireBrief(payload);
  } else if (payload.type === "workflow") {
    retireLaunch(payload);
  } else if (payload.type === "criteria") {
    for (const criterion of arrayObjectsOf(payload.criteria)) {
      retireJudge(criterion.judge);
    }
  }
};

export const retireApprovalRoles = (stored: JsonObject): JsonObject => {
  const value = copyOf(stored);

  for (const record of objectsOf(value.items)) {
    retirePayload(record.payload);

    if (isObject(record.answer) && isObject(record.answer.launch)) {
      delete record.answer.launch.roleOverrides;
    }
  }

  return value;
};

export const retireWorkflowRoles = (stored: JsonObject): JsonObject => {
  const value = copyOf(stored);

  for (const workflow of objectsOf(value.items)) {
    for (const node of objectsOf(workflow.nodes)) {
      if (Object.hasOwn(node, "role")) {
        const named = specOrNone(node.role);

        delete node.role;
        node.model = named;
      }
    }
  }

  return value;
};

export const retireSubagentRoles = (stored: JsonObject): JsonObject => {
  const value = copyOf(stored);

  for (const item of objectsOf(value.items)) {
    if (!isObject(item.dispatch)) {
      continue;
    }

    item.dispatch.spec = specOrNone(item.dispatch.spec);

    const { resolved } = item.dispatch;

    if (isObject(resolved)) {
      delete resolved.role;
      delete resolved.via;
      delete resolved.skipped;
      delete resolved.family;

      if (isRoleName(resolved.spec)) {
        resolved.spec = refSpecOf(resolved.model);
      }
    }
  }

  return value;
};

export const retireGoalRoles = (stored: JsonObject): JsonObject => {
  const value = copyOf(stored);

  for (const criterion of arrayObjectsOf(value.criteria)) {
    retireJudge(criterion.judge);

    if (isObject(criterion.verdict)) {
      retireJudge(criterion.verdict.judge);
    }
  }

  retireEnvelope(value.envelope);

  return value;
};

const unknownVersion = (kind: string, fromVersion: number): never => {
  throw new Error(`${kind} has no migration from version ${fromVersion}`);
};

export const approvalsFromV2 = (value: JsonObject): ApprovalsState =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  retireApprovalRoles(value) as ApprovalsState;

export const migrateWorkflows = (
  value: JsonObject,
  fromVersion: number
): WorkflowsState => {
  if (fromVersion !== 1) {
    return unknownVersion(WORKFLOWS_DOCUMENT, fromVersion);
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return retireWorkflowRoles(value) as WorkflowsState;
};

export const migrateSubagents = (
  value: JsonObject,
  fromVersion: number
): SubagentsState => {
  if (fromVersion !== 1) {
    return unknownVersion(SUBAGENTS_DOCUMENT, fromVersion);
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return retireSubagentRoles(value) as SubagentsState;
};

export const migrateGoal = (
  value: JsonObject,
  fromVersion: number
): GoalState => {
  if (fromVersion !== 1) {
    return unknownVersion(GOAL_DOCUMENT, fromVersion);
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return retireGoalRoles(value) as GoalState;
};
