import { defineApp, toolAnnotations, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";

import { headers, provider, serverUrl } from "./provider.ts";

export default defineApp(
  { app: { accounts: { relay: provider } } },
  async (ctx) => {
    const account = ctx.app.accounts.relay;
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
