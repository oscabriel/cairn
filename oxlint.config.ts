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
  | "nodePty"
  | "piAi"
  | "twinkleplop";

const restrictions = {
  durable: {
    paths: [
      {
        name: "@earendil-works/pi-durable",
        message:
          "pi-durable is imported only under packages/harness/ and in the tests of packages/bridge, packages/domain-sqlite and apps/server (coding standard S42).",
      },
    ],
    patterns: [
      {
        group: ["@earendil-works/pi-durable/**"],
        message:
          "pi-durable is imported only under packages/harness/ and in the tests of packages/bridge, packages/domain-sqlite and apps/server (coding standard S42).",
      },
    ],
  },
  piAi: {
    paths: [
      {
        name: "@earendil-works/pi-ai",
        allowTypeImports: true,
        message:
          "pi-ai is imported at runtime only under packages/bridge/ and packages/harness/; use `import type` elsewhere (coding standard S42).",
      },
    ],
    patterns: [
      {
        group: ["@earendil-works/pi-ai/**"],
        allowTypeImports: true,
        message:
          "pi-ai is imported at runtime only under packages/bridge/ and packages/harness/; use `import type` elsewhere (coding standard S42).",
      },
    ],
  },
  codingAgent: {
    paths: [
      {
        name: "@earendil-works/pi-coding-agent",
        message:
          "pi-coding-agent is imported only in packages/harness/src/providers/HostFallback.ts and packages/harness/src/context/PiResources.ts (coding standard S42).",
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
          "pi-ai's anthropic provider carries the Anthropic OAuth login; only packages/harness/src/providers/AnthropicGuard.ts imports it (ADR 0002).",
      },
      {
        name: "@earendil-works/pi-ai/providers/all",
        importNames: ["builtinProviders", "builtinModels"],
        message:
          "builtinProviders() and builtinModels() include the Anthropic OAuth login; only packages/harness/src/providers/AnthropicGuard.ts imports them (ADR 0002).",
      },
    ],
    patterns: [],
  },
  twinkleplop: {
    paths: [],
    patterns: [
      {
        group: ["@twinkleplop/*", "@twinkleplop/**"],
        message:
          "twinkleplop's grammars are imported only in apps/web/src/features/thread/GrammarLoader.ts, which loads each one on demand (coding standard S42).",
      },
    ],
  },
  nodePty: {
    paths: [
      {
        name: "node-pty",
        message:
          "node-pty is imported only in apps/server/src/terminal/TerminalHost.ts (coding standard S42).",
      },
    ],
    patterns: [
      {
        group: ["node-pty/**"],
        message:
          "node-pty is imported only in apps/server/src/terminal/TerminalHost.ts (coding standard S42).",
      },
    ],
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
  "twinkleplop",
  "nodePty",
];

const server = (pattern: string) => `apps/server/src/${pattern}`;

const cairn = (...names: Array<string>) =>
  names.flatMap((name) => [`@cairn/${name}`, `@cairn/${name}/**`]);

const escapes = (...names: Array<string>) =>
  ["apps", "packages", ...names].flatMap((name) => [
    `**/../${name}`,
    `**/../${name}/**`,
  ]);

const appsGroup = ["**/apps/**"];

const runtimeHostLibraries = {
  group: ["@earendil-works/**", "@anthropic-ai/**"],
  allowTypeImports: true,
};

const nodeBuiltins = ["node:*", "node:*/**"];

const piPackages = [
  "@earendil-works/pi-*",
  "@earendil-works/pi-*/**",
  "@anthropic-ai/**",
];

const strata: ReadonlyArray<{
  root: string;
  nodeFree: boolean;
  patterns: Array<{
    group: Array<string>;
    message: string;
    allowTypeImports?: boolean;
  }>;
}> = [
  {
    root: "packages/domain-sqlite/src/",
    nodeFree: false,
    patterns: [
      {
        group: [
          ...appsGroup,
          ...cairn(
            "server",
            "web",
            "cli",
            "harness",
            "bridge",
            "protocol",
            "client-logic"
          ),
          ...escapes(
            "server",
            "web",
            "cli",
            "harness",
            "bridge",
            "protocol",
            "client-logic"
          ),
          "@earendil-works/**",
          "@anthropic-ai/**",
        ],
        message:
          "packages/domain-sqlite/src stores the domain and imports only @cairn/domain among Cairn's packages, with no Pi or Agent SDK code (coding standard S42).",
      },
    ],
  },
  {
    root: "packages/harness/src/",
    nodeFree: false,
    patterns: [
      {
        group: [
          ...appsGroup,
          ...cairn(
            "server",
            "web",
            "cli",
            "domain-sqlite",
            "protocol",
            "client-logic"
          ),
          ...escapes(
            "server",
            "web",
            "cli",
            "domain-sqlite",
            "protocol",
            "client-logic"
          ),
        ],
        message:
          "packages/harness/src imports only @cairn/domain and @cairn/bridge among Cairn's packages (coding standard S42).",
      },
    ],
  },
  {
    root: "packages/bridge/src/",
    nodeFree: false,
    patterns: [
      {
        group: [
          ...appsGroup,
          ...cairn("server", "web", "cli", "domain-sqlite", "harness"),
          ...escapes("server", "web", "cli", "domain-sqlite", "harness"),
        ],
        message:
          "packages/bridge/src sits below the harness and the apps, and never imports them or the domain store (coding standard S42).",
      },
    ],
  },
  {
    root: "apps/server/src/",
    nodeFree: false,
    patterns: [
      {
        group: [
          ...cairn("web", "cli", "protocol", "client-logic"),
          ...escapes("web", "cli", "protocol", "client-logic"),
        ],
        message:
          "apps/server/src never imports the web client, the CLI or the legacy wire packages, by name or by a relative path out of apps/server (coding standard S42).",
      },
      {
        ...runtimeHostLibraries,
        message:
          "apps/server/src reaches Pi and the Agent SDK through @cairn/harness and @cairn/bridge; use `import type` for their types (coding standard S42).",
      },
    ],
  },
  {
    root: "apps/web/src/",
    nodeFree: true,
    patterns: [
      {
        group: [
          ...nodeBuiltins,
          ...cairn(
            "server",
            "cli",
            "domain-sqlite",
            "harness",
            "bridge",
            "protocol",
            "client-logic"
          ),
          ...escapes(
            "server",
            "cli",
            "domain-sqlite",
            "harness",
            "bridge",
            "protocol",
            "client-logic"
          ),
          "@earendil-works/**",
          "@anthropic-ai/**",
        ],
        message:
          "apps/web/src runs in the browser and talks to the brain over HTTP: no Node builtins, server packages, legacy wire packages, relative paths out of apps/web, Pi or Agent SDK (coding standard S42).",
      },
    ],
  },
  {
    root: "apps/cli/src/",
    nodeFree: false,
    patterns: [
      {
        group: [
          ...cairn("web", "protocol", "client-logic"),
          ...escapes("server", "web", "protocol", "client-logic"),
        ],
        message:
          "apps/cli/src never imports the web client or the legacy wire packages, and reaches the server only as @cairn/server (coding standard S42).",
      },
      {
        ...runtimeHostLibraries,
        message:
          "apps/cli/src reaches Pi and the Agent SDK through @cairn/server and @cairn/harness; use `import type` for their types (coding standard S42).",
      },
    ],
  },
  {
    root: "packages/terminal/src/",
    nodeFree: true,
    patterns: [
      {
        group: [
          ...nodeBuiltins,
          ...appsGroup,
          "@cairn/**",
          ...escapes(
            "domain",
            "domain-sqlite",
            "protocol",
            "client-logic",
            "harness",
            "bridge"
          ),
          ...piPackages,
        ],
        message:
          "The terminal wire format and Ghostty engine are shared by the browser and brain. Keep host and app dependencies in the adapters (coding standard S44).",
      },
    ],
  },
  {
    root: "packages/protocol/src/",
    nodeFree: true,
    patterns: [
      {
        group: [
          ...nodeBuiltins,
          ...appsGroup,
          ...cairn(
            "server",
            "web",
            "cli",
            "harness",
            "bridge",
            "domain-sqlite",
            "client-logic"
          ),
          ...escapes(
            "server",
            "web",
            "cli",
            "harness",
            "bridge",
            "domain-sqlite",
            "client-logic"
          ),
          ...piPackages,
        ],
        message:
          "packages/protocol/src is pure wire schema: no Node builtins, apps, the Cairn packages above it, Pi or Agent SDK (coding standard S44).",
      },
    ],
  },
  {
    root: "packages/client-logic/src/",
    nodeFree: true,
    patterns: [
      {
        group: [
          ...nodeBuiltins,
          ...appsGroup,
          ...cairn(
            "server",
            "web",
            "cli",
            "harness",
            "bridge",
            "domain-sqlite"
          ),
          ...escapes(
            "server",
            "web",
            "cli",
            "harness",
            "bridge",
            "domain-sqlite",
            "protocol"
          ),
          ...piPackages,
        ],
        message:
          "packages/client-logic/src is browser-only helpers over @cairn/protocol: no Node builtins, apps, server packages, Pi or Agent SDK (coding standard S44).",
      },
    ],
  },
];

const zones: ReadonlyArray<{
  files: Array<string>;
  allowed: ReadonlyArray<Library>;
}> = [
  { files: ["**/*.ts", "**/*.mts", "**/*.js", "**/*.mjs"], allowed: [] },
  { files: ["packages/bridge/**"], allowed: ["piAi"] },
  { files: ["packages/bridge/src/**"], allowed: ["piAi"] },
  {
    files: ["packages/bridge/test/**/*.test.ts"],
    allowed: ["piAi", "durable"],
  },
  {
    files: ["packages/bridge/src/ClaudeSdk.ts"],
    allowed: ["piAi", "agentSdk"],
  },
  { files: ["packages/domain-sqlite/src/**"], allowed: [] },
  {
    files: ["packages/domain-sqlite/test/**"],
    allowed: ["piAi", "durable"],
  },
  { files: ["packages/harness/**"], allowed: ["piAi", "durable"] },
  { files: ["packages/harness/src/**"], allowed: ["piAi", "durable"] },
  {
    files: [
      "packages/harness/src/providers/HostFallback.ts",
      "packages/harness/src/context/PiResources.ts",
    ],
    allowed: ["piAi", "durable", "codingAgent"],
  },
  {
    files: ["packages/harness/src/providers/AnthropicGuard.ts"],
    allowed: ["piAi", "durable", "anthropicOAuth"],
  },
  { files: [server("**")], allowed: [] },
  { files: [server("terminal/TerminalHost.ts")], allowed: ["nodePty"] },
  { files: ["apps/server/test/**"], allowed: ["piAi", "durable"] },
  { files: ["apps/web/src/**"], allowed: [] },
  {
    files: ["apps/web/src/features/thread/GrammarLoader.ts"],
    allowed: ["twinkleplop"],
  },
  { files: ["apps/cli/src/**"], allowed: [] },
  { files: ["packages/terminal/src/**"], allowed: [] },
  { files: ["packages/protocol/src/**"], allowed: [] },
  { files: ["packages/client-logic/src/**"], allowed: [] },
];

type Stratum = (typeof strata)[number];

const stratumOf = (files: ReadonlyArray<string>): Stratum | undefined =>
  strata.find((stratum) =>
    files.every((file) => file.startsWith(stratum.root))
  );

const refuseAllBut = (
  allowed: ReadonlyArray<Library>,
  stratum: Stratum | undefined
) => {
  const refused = libraries.filter((library) => !allowed.includes(library));

  return {
    ...(stratum?.nodeFree === true
      ? { "import/no-nodejs-modules": "error" }
      : {}),
    "no-restricted-imports": [
      "error",
      {
        paths: refused.flatMap((library) => restrictions[library].paths),
        patterns: [
          ...refused.flatMap((library) => restrictions[library].patterns),
          ...(stratum?.patterns ?? []),
        ],
      },
    ],
  } as const;
};

const boundaryOverrides = zones.map(({ files, allowed }) => ({
  files,
  rules: refuseAllBut(allowed, stratumOf(files)),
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
      files: [
        "apps/server/src/**",
        "apps/cli/src/**",
        "packages/bridge/src/**",
        "packages/harness/src/**",
      ],
      rules: { "automation/no-bare-effect-run": "error" },
    },
    {
      files: [
        server("main.ts"),
        server("dev-main.ts"),
        "apps/cli/src/main.ts",
        "**/fixtures/**",
        "**/*.test.ts",
        "**/*TestKit.ts",
      ],
      rules: { "automation/no-bare-effect-run": "off" },
    },
    {
      files: [
        "apps/server/**/*.test.ts",
        "apps/cli/**/*.test.ts",
        "tools/**/*.test.ts",
      ],
      rules: { "automation/no-raw-test-limit": "error" },
    },
    ...boundaryOverrides,
    {
      files: ["packages/domain/src/**"],
      rules: {
        "import/no-nodejs-modules": "error",
        "no-restricted-imports": [
          "error",
          {
            paths: libraries.flatMap((library) => restrictions[library].paths),
            patterns: [
              ...libraries.flatMap((library) => restrictions[library].patterns),
              {
                group: [
                  "node:*",
                  "node:*/**",
                  "bun:*",
                  "bun:*/**",
                  "better-sqlite3",
                  "@effect/platform-bun",
                  "@effect/platform-bun/**",
                  "@effect/platform-node",
                  "@effect/platform-node/**",
                  "@effect/platform-node-shared",
                  "@effect/platform-node-shared/**",
                  "@effect/sql",
                  "@effect/sql/**",
                  "@effect/sql-*",
                  "@effect/sql-*/**",
                  "effect/unstable/sql",
                  "effect/unstable/sql/**",
                  "@earendil-works/**",
                  "@anthropic-ai/**",
                  "@alchemy.run/cloudflare",
                  "@alchemy.run/cloudflare/**",
                  "@alchemy.run/docker",
                  "@alchemy.run/docker/**",
                  "@alchemy.run/aws",
                  "@alchemy.run/aws/**",
                  "@alchemy.run/gcp",
                  "@alchemy.run/gcp/**",
                  "@alchemy.run/rivet",
                  "@alchemy.run/rivet/**",
                  "@alchemy.run/effect-cluster",
                  "@alchemy.run/effect-cluster/**",
                  "@alchemy.run/domain/DurableObjects",
                  "@alchemy.run/domain/InMemory",
                  "@alchemy.run/domain/InMemoryWorkflows",
                  "@alchemy.run/domain/Cloudflare",
                  "@alchemy.run/domain/Cloudflare/**",
                  "@alchemy.run/domain/Rivet",
                  "@alchemy.run/domain/Rivet/**",
                  "@alchemy.run/domain/EffectCluster",
                  "@alchemy.run/domain/EffectCluster/**",
                  "@alchemy.run/domain/AWS",
                  "@alchemy.run/domain/AWS/**",
                  "@alchemy.run/domain/GCP",
                  "@alchemy.run/domain/GCP/**",
                  "alchemy",
                  "alchemy/**",
                  "@cairn/**",
                  "**/apps/**",
                  "**/domain-sqlite/**",
                  ...escapes(
                    "server",
                    "web",
                    "cli",
                    "harness",
                    "bridge",
                    "protocol",
                    "client-logic"
                  ),
                ],
                message:
                  "packages/domain/src must stay pure: zero Node, SQLite, host-adapter, or Pi imports.",
              },
            ],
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
