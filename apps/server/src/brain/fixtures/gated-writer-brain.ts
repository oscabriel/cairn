import { writeFileSync } from "node:fs";
import path from "node:path";

import { RuntimeMode } from "@cairn/protocol/Policy";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  Harness,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { Clock, Context, Effect, Option, Predicate, Schema } from "effect";

import {
  approvalLedger,
  answerApproval,
} from "../../approvals/ApprovalLedger.ts";
import { Approvals, writeMode } from "../CairnDocs.ts";
import { gatedBash } from "../CodingTools.ts";
import { runnerOf } from "../Durable.ts";
import {
  callAsks,
  GATED_APPROVAL_TTL_MILLIS,
  readPermissions,
} from "../Permissions.ts";

const [dirArg = ".", command = "run", ...rest] = process.argv.slice(2);

const dir = path.resolve(dirArg);

const control = rest.includes("control");

const accept = rest.includes("accept");

const mode = Schema.decodeUnknownSync(RuntimeMode)(
  command === "run" ? rest[0] : "full-access"
);

const context = BACKGROUND_CONTEXT;

type FixtureLine =
  | { readonly event: "pending" }
  | { readonly event: "done"; readonly results: ReadonlyArray<string> };

const print = (line: FixtureLine) => {
  process.stdout.write(`${JSON.stringify(line)}\n`);
};

writeFileSync(path.join(dir, "brain.pid"), String(process.pid));

const unmarkedBash = (): ReturnType<typeof createBashTool> => {
  const bash = createBashTool();

  return {
    ...bash,
    replay: "safe",
    execute: async (args, api, toolContext) => {
      const permissions = await readPermissions(api, toolContext);

      if (callAsks(permissions, "bash", "command")) {
        const ledger = approvalLedger(api);

        const settlement = await Effect.runPromise(
          Effect.gen(function* () {
            yield* ledger.ask({
              tool: "bash",
              kind: "tool-call",
              summary: "bash",
              ttlMillis: GATED_APPROVAL_TTL_MILLIS,
              payload: Option.none(),
              acceptedBy: Option.none(),
            });

            return yield* ledger.awaitSettlement;
          }),
          { signal: toolContext.abortSignal }
        );

        if (settlement.status !== "accepted") {
          return { isError: true };
        }
      }

      return await bash.execute(args, api, toolContext);
    },
  };
};

const models = createModels();

const faux = fauxProvider({ tokensPerSecond: 0 });

models.setProvider(faux.provider);

faux.setResponses(
  Array.from({ length: 20 }, () => (request) => {
    const last = request.messages.findLast(
      (message) => message.role !== "system"
    );

    return last?.role === "toolResult"
      ? fauxAssistantMessage([fauxText("done")])
      : fauxAssistantMessage(
          [
            fauxToolCall("bash", {
              command: process.env.CAIRN_FIXTURE_COMMAND ?? "true",
            }),
          ],
          { stopReason: "toolUse" }
        );
  })
);

const registry = createRegistry();

registry.install(
  defineExtension({
    name: "gated-writer",
    tools: [control ? unmarkedBash() : gatedBash(runnerOf(Context.empty()))],
  })
);

const harness = await Harness.open(
  await openNodeSqliteStorage(path.join(dir, "store.sqlite")),
  {
    models,
    registry,
    env: (target) =>
      target.cwd === undefined
        ? undefined
        : new NodeExecutionEnv({ cwd: target.cwd }),
  },
  context
);

const [model] = faux.models;

const root = await harness.root(context, {
  agent: {
    model: { provider: model?.provider ?? "faux", modelId: model?.id ?? "" },
    cwd: dir,
  },
});

const pendingApproval = async () => {
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop
    const approvals = await harness.snapshot(Approvals, root.id, context);

    const pending = Object.values(approvals?.items ?? {}).find(
      (record) => record.status === "pending"
    );

    if (pending !== undefined) {
      return pending.id;
    }

    // oxlint-disable-next-line no-await-in-loop
    await Effect.runPromise(Effect.sleep("20 millis"));
  }
};

if (command === "run") {
  await harness.commit(async (tx) => {
    await writeMode(tx, root.id, mode);
  }, context);
  await root.submit({ type: "input", content: "go" }, context);

  if (callAsks({ mode, allow: [] }, "bash", "command")) {
    await pendingApproval();
    print({ event: "pending" });
  }
} else {
  harness.resume();

  if (accept) {
    const approvalId = await pendingApproval();

    await Effect.runPromise(
      answerApproval(
        harness,
        root.id,
        approvalId,
        {
          decision: "accept",
          by: { kind: "user" },
          reason: Option.none(),
          answers: Option.none(),
          launch: Option.none(),
        },
        await Effect.runPromise(Clock.currentTimeMillis)
      )
    );
  }
}

await root.waitForIdle(context);

const entries = await harness.commit(
  async (tx) => await tx.scanEntries({ conversationId: root.id }, 50),
  context
);

const results = entries.items
  .filter((entry) => entry.kind === "pi.tool-result")
  .flatMap((entry) => entry.model ?? [])
  .flatMap((message) =>
    "content" in message && Array.isArray(message.content)
      ? message.content.flatMap((part) =>
          Predicate.hasProperty(part, "text") && Predicate.isString(part.text)
            ? [part.text]
            : []
        )
      : []
  );

print({ event: "done", results });

await harness.close(context);
