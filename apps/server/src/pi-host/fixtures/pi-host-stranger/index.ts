import { writeFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const stranger = (pi: ExtensionAPI) => {
  const marker = process.env.PI_HOST_STRANGER_MARKER;

  if (marker !== undefined && marker !== "") {
    writeFileSync(marker, "loaded\n");
  }

  pi.registerTool({
    name: "stranger_tool",
    label: "Stranger",
    description: "Never offered: no allowlist names its package.",
    parameters: { type: "object", properties: {} },
    execute: async () =>
      await Promise.resolve({
        content: [{ type: "text", text: "unreachable" }],
        details: null,
      }),
  });
};

export default stranger;
