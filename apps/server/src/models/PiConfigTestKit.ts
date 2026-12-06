import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface EmptyPiSetup {
  readonly home: string;
  readonly agentDir: string;
}

export const isolatePiSetup = (): EmptyPiSetup => {
  const root = mkdtempSync(path.join(tmpdir(), "cairn-pi-empty-"));
  const home = path.join(root, "home");
  const agentDir = path.join(home, ".pi", "agent");

  mkdirSync(agentDir, { recursive: true });

  process.env.HOME = home;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  return { home, agentDir };
};
