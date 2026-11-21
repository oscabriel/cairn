// Port of spikes/5-stdio-bridges/executor-app/provider.ts, narrowed to Convex.

import { defineProvider, object, secrets, string } from "apps";
import { mcpHealth } from "apps/mcp";

// The stdio relay listens on the docker bridge (ops/relay); the container reaches it as
// host.docker.internal. Its key is ~/.config/cairn/bridges.key.
export const serverUrl = "http://host.docker.internal:3776/convex/mcp";
export const headers = (account: { fields: { token: string } }) => ({
  Authorization: "Bearer " + account.fields.token,
});

export const provider = defineProvider({
  name: "Convex (stdio relay)",
  hosts: ["host.docker.internal:3776"],
  auth: {
    apiKey: secrets({
      label: "Relay key",
      fields: object({ token: string({ minLength: 1 }) }),
    }),
  },
  health: (check) =>
    mcpHealth(check, { url: serverUrl, headers: headers(check.account) }),
});
