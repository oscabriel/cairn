import { recommended as effectRecommended } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";
import vitest from "ultracite/oxlint/vitest";

const vitestForEffect = {
  ...vitest,
  overrides: (vitest.overrides ?? []).map((override) => ({
    ...override,
    rules: {
      ...override.rules,
      "vitest/no-standalone-expect": "off",
      "promise/prefer-await-to-then": "off",
    },
  })),
};

const agentSdk = {
  paths: [
    {
      name: "@anthropic-ai/claude-agent-sdk",
      message:
        "The Agent SDK is imported only in plugins/claude/bridge/ClaudeSdk.ts (coding standard S42).",
    },
  ],
  patterns: [
    {
      group: ["@modelcontextprotocol/sdk", "@modelcontextprotocol/sdk/**"],
      message:
        "The MCP SDK is imported only in plugins/claude/bridge/ClaudeSdk.ts (coding standard S42).",
    },
  ],
};

const anthropicOAuth = {
  paths: [
    {
      name: "@earendil-works/pi-ai/providers/anthropic",
      message:
        "pi-ai's anthropic provider carries the Anthropic OAuth login; Claude runs through the bridge (ADR 0002).",
    },
    {
      name: "@earendil-works/pi-ai/providers/all",
      message:
        "pi-ai's full provider list includes the Anthropic OAuth login; Claude runs through the bridge (ADR 0002).",
    },
  ],
};

const roamOnly = {
  group: [
    "@earendil-works/chord",
    "@earendil-works/chord/**",
    "@earendil-works/pi-durable",
    "@earendil-works/pi-durable/**",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-ai/**",
  ],
  message:
    "Plugins reach Pi through @earendil-works/pi-roam/v1 entries only (coding standard S42).",
};

const coreIgnores = core.ignorePatterns ?? [];

const agentDirs = [
  ".agent/**",
  ".agents/**",
  ".claude/**",
  ".codex/**",
  ".continue/**",
  ".cursor/**",
  ".gemini/**",
  ".opencode/**",
  ".pi/**",
  ".roo/**",
  ".windsurf/**",
];

export default defineConfig({
  env: core.env,
  extends: [core, vitestForEffect, effectRecommended],
  ignorePatterns: [...coreIgnores, ...agentDirs, "ops/executor/apps/**"],
  jsPlugins: [
    { name: "automation", specifier: "./tools/oxlint/automation/index.ts" },
  ],
  options: {
    denyWarnings: true,
    reportUnusedDisableDirectives: "error",
    typeAware: true,
  },
  overrides: [
    {
      files: ["**/*.test.ts"],
      rules: { "effecttsgo/unstable-api-usage": "off" },
    },
    {
      files: ["plugins/claude/bridge/**"],
      rules: { "automation/no-bare-effect-run": "error" },
    },
    {
      files: ["plugins/**/*.ts", "plugins/**/*.tsx", "tools/roam-kit.ts"],
      excludeFiles: [
        "plugins/claude/bridge/**",
        "plugins/claude/bridge-test/**",
      ],
      rules: {
        "automation/no-ambient-nondeterminism": "off",
        "consistent-return": "off",
        "no-await-in-loop": "off",
        "require-await": "off",
        "typescript/consistent-type-definitions": "off",
        "typescript/no-floating-promises": [
          "error",
          {
            allowForKnownSafeCalls: [
              { from: "package", name: ["it"], package: "node:test" },
            ],
          },
        ],
        "typescript/no-unsafe-type-assertion": "off",
        "typescript/return-await": "off",
        "typescript/unbound-method": "off",
        "unicorn/no-await-expression-member": "off",
      },
    },
    {
      files: ["plugins/*/test/**/*.test.{ts,tsx}"],
      plugins: ["vitest"],
      rules: { "vitest/no-import-node-test": "off" },
    },
    {
      files: ["**/*.ts", "**/*.tsx"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [...agentSdk.paths, ...anthropicOAuth.paths],
            patterns: agentSdk.patterns,
          },
        ],
      },
    },
    {
      files: ["plugins/claude/bridge/ClaudeSdk.ts"],
      rules: {
        "no-restricted-imports": ["error", { paths: anthropicOAuth.paths }],
      },
    },
    {
      files: ["plugins/**/*.ts", "plugins/**/*.tsx"],
      excludeFiles: [
        "plugins/claude/bridge/**",
        "plugins/claude/bridge-test/**",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [...agentSdk.paths, ...anthropicOAuth.paths],
            patterns: [...agentSdk.patterns, roamOnly],
          },
        ],
      },
    },
  ],
  rules: {
    "automation/no-ambient-nondeterminism": "error",
    "automation/no-silent-error-swallow": "error",
    "effecttsgo/prefer-barrel-import": "error",
    "effecttsgo/schema-class-missing-brand": "off",
    "func-names": "off",
    "max-classes-per-file": "off",
    "no-empty": "off",
    "no-empty-function": "off",
    "no-redeclare": "off",
    "oxc/no-accumulating-spread": "error",
    "promise/prefer-await-to-then": "error",
    "require-yield": "off",
    "sort-keys": "off",
    "typescript/array-type": [
      "error",
      { default: "generic", readonly: "generic" },
    ],
    "typescript/consistent-indexed-object-style": "off",
    "typescript/method-signature-style": "off",
    "unicorn/filename-case": [
      "error",
      { cases: { kebabCase: true, pascalCase: true } },
    ],
    "unicorn/no-array-method-this-argument": "off",
    "unicorn/no-immediate-mutation": "off",
    "unicorn/prefer-reflect-apply": "off",
    "unicorn/throw-new-error": "off",
  },
});
