import { defineProvider, object, secrets, string } from "apps";
import { mcpHealth } from "apps/mcp";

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
