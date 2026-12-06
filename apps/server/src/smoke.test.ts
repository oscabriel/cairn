import { applyImmutable } from "@earendil-works/chord/delta";
import {
  createProvider,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentSystemMessage,
  isContextOverflow,
  isRetryableAssistantError,
} from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  DefaultPackageManager,
  formatSkillsForPrompt,
  getAgentDir,
  loadProjectContextFiles,
  loadSkills,
  ModelRuntime,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { defineExtension, Harness } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import { registerEnvConformance } from "@earendil-works/pi-durable/testing";
import { McpClient, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { adaptOAuthProvider } from "@earendil-works/pi-mcp/oauth";
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import { assert, describe, it } from "@effect/vitest";

const names = {
  ModelRuntime,
  SettingsManager,
  DefaultPackageManager,
  loadSkills,
  formatSkillsForPrompt,
  loadProjectContextFiles,
  getAgentDir,
  "SqliteClient.layer": SqliteClient.layer,
  "SqliteMigrator.layer": SqliteMigrator.layer,
  "SqliteMigrator.fromRecord": SqliteMigrator.fromRecord,
  CodemodeSandbox,
  createCodemodeExtension,
  Harness,
  defineExtension,
  NodeExecutionEnv,
  createNodePhotonImages,
  CURRENT_SQLITE_SCHEMA_VERSION,
  registerEnvConformance,
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
  isRetryableAssistantError,
  isContextOverflow,
  createProvider,
  getCurrentSystemMessage,
  getBuiltinModels,
  createModels,
  "ModelRuntime#registerNativeProvider": Object.hasOwn(
    ModelRuntime.prototype,
    "registerNativeProvider"
  )
    ? true
    : undefined,
  McpClient,
  StreamableHttpTransport,
  adaptOAuthProvider,
  applyImmutable,
};

describe("installed dependencies", () => {
  it.each(Object.entries(names))("exports %s", ([, value]) => {
    assert.isDefined(value);
  });
});
