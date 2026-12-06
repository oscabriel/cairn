import {
  PROGRAM_CODE_LIMIT_BYTES,
  ProgramPayload,
} from "@cairn/protocol/Policy";
import type { RuntimeMode } from "@cairn/protocol/Policy";
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import {
  Context,
  Effect,
  FiberSet,
  Layer,
  Match,
  Option,
  Schema,
  Result,
} from "effect";
import { Type } from "typebox";

import type { ApprovalLedger } from "../approvals/ApprovalLedger.ts";
import { approvalLedger } from "../approvals/ApprovalLedger.ts";
import { Brain } from "../brain/Brain.ts";
import { Approvals } from "../brain/CairnDocs.ts";
import { durable } from "../brain/Durable.ts";
import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { callAsks, readPermissions } from "../brain/Permissions.ts";
import type { ThreadPermissions } from "../brain/Permissions.ts";
import { ExecutorLink } from "./ExecutorLink.ts";
import type { ExecutorCallError } from "./ExecutorLink.ts";
import { cut, failed, succeeded } from "./ExecutorReply.ts";
import type { JsonObject, ToolOutcome } from "./ExecutorReply.ts";
import {
  callRefusal,
  discoveryRefusal,
  executeRefusal,
  ExecutorScope,
  filterDescribe,
  filterSearch,
  filterSkills,
} from "./ExecutorScope.ts";
import { gatedCall } from "./GatedCall.ts";

export const EXECUTOR_EXTENSION = "cairn-executor";

export const EXECUTOR_TOOL_NAMES = [
  "executor_skills",
  "executor_search",
  "executor_describe",
  "executor_call",
  "executor_execute",
] as const;

export const CODE_MAX = 65_536;

const SUMMARY_MAX = 120;

const acceptedBy = (
  permissions: ThreadPermissions,
  tool: string
): Option.Option<RuntimeMode> =>
  callAsks(permissions, tool, "executor")
    ? Option.none()
    : Option.some(permissions.mode);

const isProgramPayload = Schema.is(ProgramPayload);

const decodeJsonObject = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.MutableJson)
);

const toResult = (outcome: ToolOutcome): ToolExecutionResult => {
  const output = [
    { type: "text" as const, text: outcome.text },
    ...(outcome.images ?? []).map(({ data, mimeType }) => ({
      type: "image" as const,
      data,
      mimeType,
    })),
  ];

  if (outcome.isError) {
    const diagnostics = [{ severity: "error" as const, message: outcome.text }];

    return Option.match(outcome.value, {
      onNone: () => ({ output, isError: true, diagnostics }),
      onSome: (structuredOutput) => ({
        output,
        structuredOutput,
        isError: true,
        diagnostics,
      }),
    });
  }

  return Option.match(outcome.value, {
    onNone: () => ({ output }),
    onSome: (structuredOutput) => ({ output, structuredOutput }),
  });
};

const discoveryFailure = (error: ExecutorCallError) =>
  failed(
    error.reason === "sign_in_required"
      ? `${error.message} Tell the user; they connect Executor from Cairn's settings.`
      : `Executor could not answer: ${error.message}`
  );

const discover = Effect.fn("ExecutorExtension.discover")(function* (
  name: "skills" | "search" | "describe",
  args: JsonObject
) {
  const link = yield* ExecutorLink;
  const refusal = discoveryRefusal(name, args);

  if (Option.isSome(refusal)) {
    return failed(refusal.value);
  }

  const reply = yield* link.call(name, args).pipe(Effect.result);

  if (Result.isFailure(reply)) {
    return discoveryFailure(reply.failure);
  }

  const { structured, text, isError } = reply.success;

  if (Option.isNone(structured)) {
    return failed(text === "" ? "Executor refused the request." : text);
  }

  const filtered = Match.value(name).pipe(
    Match.when("search", () => filterSearch(structured.value)),
    Match.when("describe", () => filterDescribe(structured.value)),
    Match.when("skills", () => filterSkills(structured.value)),
    Match.exhaustive
  );

  const outcome = succeeded(filtered.value);

  const note =
    filtered.hidden > 0
      ? `\n\n(Cairn: ${filtered.hidden} result(s) from Executor's own app were left out.)`
      : "";

  return { ...outcome, text: `${outcome.text}${note}`, isError };
});

const callTool = Effect.fn("ExecutorExtension.call")(function* (
  path: string,
  input: JsonObject,
  cwd: Option.Option<string>,
  permissions: ThreadPermissions,
  ledger: ApprovalLedger
) {
  const scopes = yield* ExecutorScope;
  const scope = yield* scopes.forCwd(cwd);
  const refusal = callRefusal(scope, path, input);

  if (Option.isSome(refusal)) {
    return failed(refusal.value);
  }

  return yield* gatedCall(ledger, {
    kind: "call",
    request: { calls: [{ path, input }] },
    summary: cut(`${path} ${JSON.stringify(input)}`, SUMMARY_MAX),
    payload: Option.none(),
    acceptedBy: acceptedBy(permissions, "executor_call"),
  });
});

const executeTool = Effect.fn("ExecutorExtension.execute")(function* (
  code: string,
  permissions: ThreadPermissions,
  ledger: ApprovalLedger
) {
  const refusal = executeRefusal(code);

  if (Option.isSome(refusal)) {
    return failed(refusal.value);
  }

  const program = { type: "program", code };
  const accepted = acceptedBy(permissions, "executor_execute");
  const fits = isProgramPayload(program);

  if (Option.isNone(accepted) && !fits) {
    return failed(
      `The program is longer than an approval card can show (${PROGRAM_CODE_LIMIT_BYTES} bytes), and this thread asks before running programs, so nothing was asked or sent. Split it into smaller programs, or call tools.executor_call for each step.`
    );
  }

  return yield* gatedCall(ledger, {
    kind: "execute",
    request: { code },
    summary: cut(
      `executor_execute ${code.trim().split("\n")[0] ?? ""}`,
      SUMMARY_MAX
    ),
    payload: fits ? Option.some(program) : Option.none(),
    acceptedBy: accepted,
  });
});

export interface UnfinishedRequest {
  readonly conversationId: number;
  readonly approvalId: string;
  readonly requestId: string;
}

export const unfinishedExecutorRequests = Effect.gen(function* () {
  const brain = yield* Brain;
  const session = yield* brain.session;

  const inspection = yield* durable(
    "inspect",
    async (context) => await session.harness.inspect(context)
  );

  const conversations = new Set(
    inspection.tasks.map((task) => task.record.conversationId)
  );

  const found: Array<UnfinishedRequest> = [];

  for (const conversationId of conversations) {
    const approvals = yield* durable(
      "approvals.read",
      async (context) =>
        await session.harness.snapshot(Approvals, conversationId, context)
    );

    for (const record of Object.values(approvals?.items ?? {})) {
      if (record.run === "started" && record.executorRequestId !== null) {
        found.push({
          conversationId,
          approvalId: record.id,
          requestId: record.executorRequestId,
        });
      }
    }
  }

  return found;
});

export class ExecutorExtension extends Context.Service<
  ExecutorExtension,
  { readonly extension: CairnExtension }
>()("cairn/server/executor/ExecutorExtension") {
  static readonly layerNoDeps = Layer.effect(
    ExecutorExtension,
    Effect.gen(function* () {
      const run = yield* FiberSet.makeRuntimePromise<
        ExecutorLink | ExecutorScope
      >();

      const runTool = async (
        outcome: Effect.Effect<
          ToolOutcome,
          never,
          ExecutorLink | ExecutorScope
        >,
        signal: AbortSignal | undefined
      ) =>
        toResult(
          await run(outcome, signal === undefined ? undefined : { signal })
        );

      const structuredOutputSchema = Type.Unknown();

      const skills = defineTool({
        name: "executor_skills",
        description:
          "Read Executor's skills (how to use its apps). With no arguments, lists them; with `app` and `name`, returns one. Start with app `executor`, name `executor`.",
        parameters: Type.Object({
          app: Type.Optional(
            Type.String({ description: "An app slug, such as github." })
          ),
          name: Type.Optional(
            Type.String({ description: "A skill name from the list." })
          ),
          file: Type.Optional(
            Type.String({ description: "A file inside the skill." })
          ),
        }),
        structuredOutputSchema,
        callers: ["tools"],
        replay: "safe",
        execute: async (args, _api, context) =>
          await runTool(discover("skills", { ...args }), context.abortSignal),
      });

      const search = defineTool({
        name: "executor_search",
        description:
          "Find Executor app tools by words. Returns exact paths (tools.<app>.<tool>) and one-line input types; pass a path to tools.executor_describe for the full signature, then to tools.executor_call.",
        parameters: Type.Object({
          query: Type.Optional(Type.String()),
          namespace: Type.Optional(
            Type.String({
              description:
                "An app slug, such as github, or a namespace inside it.",
            })
          ),
          limit: Type.Optional(Type.Integer({ minimum: 1 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
        }),
        structuredOutputSchema,
        callers: ["tools"],
        replay: "safe",
        execute: async (args, _api, context) =>
          await runTool(discover("search", { ...args }), context.abortSignal),
      });

      const describe = defineTool({
        name: "executor_describe",
        description:
          "Full descriptions and TypeScript signatures of Executor tools at exact paths from tools.executor_search.",
        parameters: Type.Object({
          paths: Type.Array(Type.String(), { minItems: 1, maxItems: 20 }),
        }),
        structuredOutputSchema,
        callers: ["tools"],
        replay: "safe",
        execute: async (args, _api, context) =>
          await runTool(
            discover("describe", { paths: [...args.paths] }),
            context.abortSignal
          ),
      });

      const call = defineTool({
        name: "executor_call",
        description:
          "Call one Executor app tool by its exact path from tools.executor_search, with its input. Credentials stay in Executor. Returns the tool's value. " +
          "An interrupted call may have run: check with a safe read before calling again.",
        parameters: Type.Object({
          path: Type.String({
            description: "An exact path, such as tools.github.issues.list.",
          }),
          input: Type.Optional(
            Type.Record(Type.String(), Type.Unknown(), {
              description: "The tool's input, matching its input type.",
            })
          ),
        }),
        structuredOutputSchema,
        callers: ["tools"],
        replay: "safe",
        execute: async (args, api, context) => {
          const agent = await api.agent(context);
          const permissions = await readPermissions(api, context);
          const input = decodeJsonObject(args.input ?? {});

          const outcome = Option.match(input, {
            onNone: () =>
              Effect.succeed(
                failed(
                  "tools.executor_call's input must be a JSON object. Nothing was sent to Executor."
                )
              ),
            onSome: (value) =>
              callTool(
                args.path,
                value,
                Option.fromUndefinedOr(agent.cwd),
                permissions,
                approvalLedger(api)
              ),
          });

          return await runTool(outcome, context.abortSignal);
        },
      });

      const execute = defineTool({
        name: "executor_execute",
        description:
          "Run a JavaScript program over Executor apps, when one call's result feeds another or a large result should be filtered inside Executor; the tools are async functions at their paths (tools.<app>.<tool>). " +
          "Read tools.executor_skills (app executor, name code-mode) first. A program is never rerun: earlier calls may have completed.",
        parameters: Type.Object({ code: Type.String({ maxLength: CODE_MAX }) }),
        structuredOutputSchema,
        callers: ["tools"],
        replay: "safe",
        execute: async (args, api, context) =>
          await runTool(
            executeTool(
              args.code,
              await readPermissions(api, context),
              approvalLedger(api)
            ),
            context.abortSignal
          ),
      });

      return ExecutorExtension.of({
        extension: {
          order: ExtensionOrder.executor,
          extension: defineExtension({
            name: EXECUTOR_EXTENSION,
            namespace: {
              name: "executor",
              description:
                "The user's connected apps and services through Executor: search them, read their docs, call them.",
            },
            tools: [skills, search, describe, call, execute],
          }),
        },
      });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(ExecutorScope.layer)
  );
}
