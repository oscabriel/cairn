import type { ThreadId } from "@cairn/protocol/Ids";
import { Effect, Option } from "effect";

import { Brain } from "../brain/Brain.ts";
import { ThreadReceipt } from "../brain/CairnDocs.ts";
import { durable } from "../brain/Durable.ts";
import { ChildWorkspaces } from "../workspaces/ChildWorkspaces.ts";

export const repairChildWorkspacesAtBoot = Effect.gen(function* () {
  const found = yield* Effect.serviceOption(Brain);

  if (Option.isNone(found)) {
    return;
  }

  const { harness } = yield* found.value.session;
  const workspaces = yield* ChildWorkspaces;

  const landed = (child: ThreadId) =>
    durable(
      "receipt.read",
      async (context) => await harness.snapshot(ThreadReceipt, child, context)
    ).pipe(
      Effect.map(
        (receipt) => receipt !== undefined && receipt.conversationId > 0
      ),
      Effect.catchTag("DurableCallError", (failure) =>
        Effect.logWarning("child workspace receipt unreadable").pipe(
          Effect.annotateLogs({
            event: "child_workspace_receipt_unreadable",
            child,
            cause: failure.message,
          }),
          Effect.as(true)
        )
      )
    );

  yield* workspaces.repair(landed);
});
