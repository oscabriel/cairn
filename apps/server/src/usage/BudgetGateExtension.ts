import { ThreadId } from "@cairn/protocol/Ids";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import { Context, Effect, FiberSet, Layer, Option, Schema } from "effect";

import { ThreadMeta } from "../brain/CairnDocs.ts";
import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { BudgetBook, DELEGATING_TOOLS } from "./BudgetBook.ts";
import { gateDecision } from "./Budgets.ts";

export const BUDGETS_EXTENSION = "cairn.budgets";

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export class BudgetGate extends Context.Service<
  BudgetGate,
  {
    readonly extension: CairnExtension;
  }
>()("cairn/server/usage/BudgetGateExtension/BudgetGate") {
  static readonly layer = Layer.effect(
    BudgetGate,
    Effect.gen(function* () {
      const book = yield* BudgetBook;
      const run = yield* FiberSet.makeRuntimePromise();

      const decide = Effect.fn("BudgetGate.decide")(
        function* (
          threadId: ThreadId,
          tool: string,
          target: Option.Option<ThreadId>
        ) {
          return gateDecision(
            tool,
            yield* book.coveringOf(threadId),
            Option.isSome(target) ? yield* book.coveringOf(target.value) : []
          );
        },
        (effect, threadId, tool) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("budget gate did not answer", cause).pipe(
                Effect.annotateLogs({
                  event: "budget_gate_failed",
                  threadId,
                  tool,
                }),
                Effect.as(Option.none<string>())
              )
            )
          )
      );

      const extension = defineExtension({
        name: BUDGETS_EXTENSION,
        hooks: [
          hook(ToolTask, {
            beforeTool: async (call, api, context) => {
              const meta = await api.snapshot(
                ThreadMeta,
                api.conversationId,
                context
              );

              const threadId = decodeThreadId(meta?.threadId);

              const target = DELEGATING_TOOLS.has(call.name)
                ? decodeThreadId(call.arguments.subagent)
                : Option.none<ThreadId>();

              const block = await run(
                Option.match(threadId, {
                  onNone: () => Effect.succeedNone,
                  onSome: (thread) => decide(thread, call.name, target),
                })
              );

              return Option.getOrUndefined(
                Option.map(block, (text) => ({ block: text }))
              );
            },
          }),
        ],
      });

      return BudgetGate.of({
        extension: { order: ExtensionOrder.budgets, extension },
      });
    })
  );
}
