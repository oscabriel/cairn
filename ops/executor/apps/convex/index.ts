// Port of spikes/5-stdio-bridges/executor-app/index.ts: Convex as its own app, not a router inside
// Cairn bridges. `convex mcp start` runs unscoped, so every call names its `projectDir`.

import { defineApp, toolAnnotations, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";

import { headers, provider, serverUrl } from "./provider.ts";

export default defineApp(
  { app: { accounts: { relay: provider } } },
  async (ctx) => {
    const account = ctx.app.accounts.relay;
    // Tools the server marks destructive ask for approval, as quick add would.
    const tools = withApprovals(
      await mcpRouter({
        url: serverUrl,
        account,
        headers: headers(account),
        cache: ctx.cache,
        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      }),
      (tool) =>
        toolAnnotations(tool)?.destructiveHint === true ? always() : undefined
    );
    return { tools };
  }
);
