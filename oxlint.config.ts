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

type Library =
  | "agentSdk"
  | "anthropicOAuth"
  | "codingAgent"
  | "durable"
  | "piAi";

const restrictions = {
  durable: {
    paths: [
      {
        name: "@earendil-works/pi-durable",
        message:
          "pi-durable is imported only under apps/server/src/brain/, in *Extension.ts files and in phase 2's tool folders (subagents/, approvals/, workflows/, verdicts/, reach/, pi-host/, models/ResultTool.ts, usage/BudgetSources.ts) (coding standard S42).",
      },
    ],
    patterns: [
      {
        group: ["@earendil-works/pi-durable/**"],
        message:
          "pi-durable is imported only under apps/server/src/brain/, in *Extension.ts files and in phase 2's tool folders (subagents/, approvals/, workflows/, verdicts/, reach/, pi-host/, models/ResultTool.ts, usage/BudgetSources.ts) (coding standard S42).",
      },
    ],
  },
  piAi: {
    paths: [
      {
        name: "@earendil-works/pi-ai",
        allowTypeImports: true,
        message:
          "pi-ai is imported at runtime only under brain/, models/, *Extension.ts and packages/bridge/; use `import type` elsewhere (coding standard S42).",
      },
    ],
    patterns: [
      {
        group: ["@earendil-works/pi-ai/**"],
        allowTypeImports: true,
        message:
          "pi-ai is imported at runtime only under brain/, models/, *Extension.ts and packages/bridge/; use `import type` elsewhere (coding standard S42).",
      },
    ],
  },
  codingAgent: {
    paths: [
      {
        name: "@earendil-works/pi-coding-agent",
        message:
          "pi-coding-agent is imported only in models/PiModelSource.ts, models/PiConfig.ts, skills/ and pi-host/ (coding standard S42).",
      },
    ],
    patterns: [],
  },
  agentSdk: {
    paths: [
      {
        name: "@anthropic-ai/claude-agent-sdk",
        message:
          "The Agent SDK is imported only in packages/bridge/src/ClaudeSdk.ts (coding standard S42).",
      },
    ],
    patterns: [
      {
        group: ["@modelcontextprotocol/sdk", "@modelcontextprotocol/sdk/**"],
        message:
          "The MCP SDK is imported only in packages/bridge/src/ClaudeSdk.ts (coding standard S42).",
      },
    ],
  },
  anthropicOAuth: {
    paths: [
      {
        name: "@earendil-works/pi-ai/providers/anthropic",
        message:
          "pi-ai's anthropic provider carries the Anthropic OAuth login; only models/AnthropicGuard.ts imports it (ADR 0002).",
      },
      {
        name: "@earendil-works/pi-ai/providers/all",
        importNames: ["builtinProviders", "builtinModels"],
        message:
          "builtinProviders() and builtinModels() include the Anthropic OAuth login; only models/AnthropicGuard.ts imports them (ADR 0002).",
      },
    ],
    patterns: [],
  },
} satisfies Record<
  Library,
  {
    paths: Array<{
      name: string;
      message: string;
      allowTypeImports?: boolean;
      importNames?: Array<string>;
    }>;
    patterns: Array<{
      group: Array<string>;
      message: string;
      allowTypeImports?: boolean;
    }>;
  }
>;

const libraries: ReadonlyArray<Library> = [
  "durable",
  "piAi",
  "codingAgent",
  "agentSdk",
  "anthropicOAuth",
];

const refuseAllBut = (allowed: ReadonlyArray<Library>) => {
  const refused = libraries.filter((library) => !allowed.includes(library));

  return {
    "no-restricted-imports": [
      "error",
      {
        paths: refused.flatMap((library) => restrictions[library].paths),
        patterns: refused.flatMap((library) => restrictions[library].patterns),
      },
    ],
  } as const;
};

const server = (pattern: string) => `apps/server/src/${pattern}`;

const zones: ReadonlyArray<{
  files: Array<string>;
  allowed: ReadonlyArray<Library>;
}> = [
  { files: ["**/*.ts", "**/*.mts", "**/*.js", "**/*.mjs"], allowed: [] },
  { files: ["packages/bridge/**"], allowed: ["piAi"] },
  { files: ["packages/bridge/src/**/*.test.ts"], allowed: ["piAi", "durable"] },
  {
    files: ["packages/bridge/src/ClaudeSdk.ts"],
    allowed: ["piAi", "agentSdk"],
  },
  { files: [server("models/**")], allowed: ["piAi"] },
  {
    files: [server("models/PiModelSource.ts"), server("models/PiConfig.ts")],
    allowed: ["piAi", "codingAgent"],
  },
  {
    files: [server("models/AnthropicGuard.ts")],
    allowed: ["piAi", "anthropicOAuth"],
  },
  { files: [server("skills/**")], allowed: ["codingAgent"] },
  { files: [server("brain/**")], allowed: ["durable", "piAi"] },
  {
    files: [
      server("subagents/**"),
      server("approvals/**"),
      server("workflows/**"),
      server("verdicts/**"),
      server("reach/**"),
      server("models/ResultTool.ts"),
      server("usage/BudgetSources.ts"),
      server("usage/BudgetSources.test.ts"),
    ],
    allowed: ["durable", "piAi"],
  },
  {
    files: [server("pi-host/**")],
    allowed: ["durable", "piAi", "codingAgent"],
  },
  {
    files: [server("**/*Extension.ts"), server("**/*Extension.test.ts")],
    allowed: ["durable", "piAi"],
  },
  { files: [server("attachments/ImagePrepare.ts")], allowed: ["durable"] },
  {
    files: [server("pi-host/**/*Extension.ts")],
    allowed: ["durable", "piAi", "codingAgent"],
  },
  {
    files: [server("skills/**/*Extension.ts")],
    allowed: ["durable", "piAi", "codingAgent"],
  },
  {
    files: [server("smoke.test.ts")],
    allowed: ["durable", "piAi", "codingAgent"],
  },
];

const boundaryOverrides = zones.map(({ files, allowed }) => ({
  files,
  rules: refuseAllBut(allowed),
}));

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
      rules: {
        "effecttsgo/unstable-api-usage": "off",
      },
    },
    {
      files: ["apps/server/src/**", "packages/bridge/src/**"],
      rules: { "automation/no-bare-effect-run": "error" },
    },
    {
      files: [
        server("main.ts"),
        server("dev-main.ts"),
        server("attachments/ExtractWorker.ts"),
        server("brain/conformance/**"),
        "**/fixtures/**",
        "**/*.test.ts",
        "**/*TestKit.ts",
      ],
      rules: { "automation/no-bare-effect-run": "off" },
    },
    {
      files: [server("**/*.test.ts"), "tools/**/*.test.ts"],
      rules: { "automation/no-raw-test-limit": "error" },
    },
    ...boundaryOverrides,
    {
      files: ["apps/web/src/page/**/index.ts"],
      rules: { "oxc/no-barrel-file": "off" },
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
