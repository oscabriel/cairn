import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  ToolExecutionApi,
  ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import {
  Array as Arr,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
} from "effect";
import { Type } from "typebox";

import { threadProcessEnv } from "./Arms.ts";
import {
  MIN_TRAILER_GIT,
  parseGitVersion,
  supportsTrailer,
  threadOfCall,
  withTrailerHook,
} from "./CommitTrailer.ts";
import { durableRunner } from "./Durable.ts";
import type { DurableRunner } from "./Durable.ts";
import { ExtensionOrder } from "./Extensions.ts";
import type { CairnExtension } from "./Extensions.ts";
import { GitVersion } from "./GitVersion.ts";
import { gatedTool } from "./Permissions.ts";

export const CODING_TOOLS = "coding-tools";

const runSearch = async (
  api: ToolExecutionApi,
  argv: ReadonlyArray<string>,
  context: ChordContext,
  empty: string
): Promise<ToolExecutionResult> => {
  const { env } = api;

  if (env === undefined) {
    throw new Error(
      `${argv[0] ?? "search"} has no working directory for this thread; it cannot run.`
    );
  }

  const options = {
    env: threadProcessEnv(process.env),
    inheritEnv: false,
    onOutput: (text: string) => {
      api.output(text);
    },
  };

  const result = await env.exec(argv, options, context);

  if (!result.ok) {
    throw new Error(
      `${argv[0] ?? "search"} could not start: ${result.error.message}`
    );
  }

  if (result.value.exitCode === 1 && api.retainedOutput().text === "") {
    return { output: [{ type: "text", text: empty }] };
  }

  if (result.value.exitCode !== 0) {
    return { isError: true };
  }

  return api.retainedOutput().text === ""
    ? { output: [{ type: "text", text: empty }] }
    : {};
};

const optionalPath = Type.Optional(
  Type.String({
    description:
      "File or directory to search, relative to the working directory. Default: the working directory.",
  })
);

const grep = defineTool({
  name: "grep",
  description:
    "Search file contents with ripgrep. Returns matching lines as path:line:text. Respects .gitignore.",
  parameters: Type.Object({
    pattern: Type.String({ description: "A Rust regular expression." }),
    path: optionalPath,
    glob: Type.Optional(
      Type.String({
        description: "Only search files matching this glob, such as *.ts.",
      })
    ),
    ignoreCase: Type.Optional(Type.Boolean()),
  }),
  replay: "safe",
  execute: async (args, api, context) => {
    const caseFlags = args.ignoreCase === true ? ["--ignore-case"] : [];

    return await runSearch(
      api,
      [
        "rg",
        "--line-number",
        "--no-heading",
        "--color=never",
        ...caseFlags,
        ...Arr.fromNullishOr(args.glob).flatMap((glob) => ["--glob", glob]),
        "--",
        args.pattern,
        args.path ?? ".",
      ],
      context,
      "No matches."
    );
  },
});

const find = defineTool({
  name: "find",
  description:
    "Find files and directories by name with fd. Returns one path per line. Respects .gitignore.",
  parameters: Type.Object({
    pattern: Type.Optional(
      Type.String({
        description:
          "A regular expression matched against names. Default: every entry.",
      })
    ),
    path: optionalPath,
    type: Type.Optional(
      Type.Union([Type.Literal("file"), Type.Literal("directory")])
    ),
  }),
  replay: "safe",
  execute: async (args, api, context) =>
    await runSearch(
      api,
      [
        "fd",
        "--color=never",
        ...Arr.fromNullishOr(args.type).flatMap((type) => [
          "--type",
          type === "file" ? "f" : "d",
        ]),
        "--",
        args.pattern ?? ".",
        args.path ?? ".",
      ],
      context,
      "Nothing found."
    ),
});

const ls = defineTool({
  name: "ls",
  description:
    "List a directory, hidden entries included, with sizes and kinds.",
  parameters: Type.Object({ path: optionalPath }),
  replay: "safe",
  execute: async (args, api, context) =>
    await runSearch(
      api,
      ["ls", "-lA", "--", args.path ?? "."],
      context,
      "The directory is empty."
    ),
});

export const BASH_DEFAULT_TIMEOUT_SECONDS = 120;

export const BASH_MAX_TIMEOUT_SECONDS = 600;

export const bashTimeoutSeconds = (asked?: number): number =>
  asked === undefined
    ? BASH_DEFAULT_TIMEOUT_SECONDS
    : Math.min(asked, BASH_MAX_TIMEOUT_SECONDS);

const BASH_TIMEOUT_NOTE = `Without a timeout a command stops after ${BASH_DEFAULT_TIMEOUT_SECONDS} seconds; pass up to ${BASH_MAX_TIMEOUT_SECONDS} for a longer one.`;

const boundedBash = (bash: ReturnType<typeof createBashTool>) => {
  const { properties: declared } = bash.parameters;
  const properties = Predicate.isObject(declared) ? declared : {};

  const timeout =
    Predicate.hasProperty(properties, "timeout") &&
    Predicate.isObject(properties.timeout)
      ? properties.timeout
      : {};

  return {
    ...bash,
    description: `${bash.description} ${BASH_TIMEOUT_NOTE}`,
    parameters: {
      ...bash.parameters,
      properties: {
        ...properties,
        timeout: {
          ...timeout,
          description: `Timeout in seconds. ${BASH_TIMEOUT_NOTE}`,
        },
      },
    },
    execute: async (...[args, ...rest]: Parameters<typeof bash.execute>) =>
      await bash.execute(
        { ...args, timeout: bashTimeoutSeconds(args.timeout) },
        ...rest
      ),
  };
};

export interface BashOptions {
  readonly trailer: boolean;
}

const TRAILER_ON: BashOptions = { trailer: true };

export const gatedBash = (
  run: DurableRunner,
  options: BashOptions = TRAILER_ON
) =>
  gatedTool(
    boundedBash(
      createBashTool({
        prepare: async (execution, api, context) => {
          const env = { ...threadProcessEnv(process.env), ...execution.env };

          const thread = options.trailer
            ? await threadOfCall(api, context)
            : Option.none();

          execution.env = Option.isSome(thread)
            ? withTrailerHook(env, thread.value)
            : env;
          execution.inheritEnv = false;
        },
      })
    ),
    "command",
    (args) => `bash: ${args.command}`,
    run
  );

const codingTools = (
  images: ImageProcessor,
  bash: BashOptions,
  run: DurableRunner
) => {
  const read = createReadTool({ images });

  return defineExtension({
    name: CODING_TOOLS,
    tools: [
      { ...read, replay: "safe" as const },
      gatedTool(createWriteTool(), "edit", (args) => `write ${args.path}`, run),
      gatedTool(
        createEditTool(),
        "edit",
        (args) =>
          `edit ${args.path} (${args.edits.length} ${args.edits.length === 1 ? "change" : "changes"})`,
        run
      ),
      gatedBash(run, bash),
      grep,
      find,
      ls,
    ],
  });
};

export class CodingTools extends Context.Service<
  CodingTools,
  { readonly extension: CairnExtension }
>()("cairn/server/brain/CodingTools") {
  static readonly layerNoDeps = Layer.effect(
    CodingTools,
    Effect.gen(function* () {
      const { line: output } = yield* GitVersion;

      const images = yield* Effect.promise(
        async () => await createNodePhotonImages()
      );

      const trailer = Option.exists(parseGitVersion(output), supportsTrailer);

      if (!trailer) {
        yield* Effect.logWarning(
          `commit trailer off: it needs git ${String(MIN_TRAILER_GIT.major)}.${String(MIN_TRAILER_GIT.minor)} or later`
        ).pipe(
          Effect.annotateLogs({
            event: "commit_trailer_skipped",
            git: output.trim(),
          })
        );
      }

      return CodingTools.of({
        extension: {
          order: ExtensionOrder.codingTools,
          extension: codingTools(images, { trailer }, yield* durableRunner),
        },
      });
    })
  );
}
