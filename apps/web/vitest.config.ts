// Web tests run in happy-dom with Effect UI's testing utilities (`effect/ui/testing`, `effect/ui/html/testing`).

import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    environment: "happy-dom",
    name: "web",
  },
});
