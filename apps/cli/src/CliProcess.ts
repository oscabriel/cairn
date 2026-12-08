import path from "node:path";

import { Context } from "effect";

export interface CliProcessFacts {
  readonly nodePath: string;
  readonly entrypoint: string;
  readonly platform: string;
}

export class CliProcess extends Context.Reference<CliProcessFacts>(
  "cairn/cli/CliProcess",
  {
    defaultValue: () => ({
      nodePath: process.execPath,
      entrypoint: path.join(import.meta.dirname, "main.ts"),
      platform: process.platform,
    }),
  }
) {}
