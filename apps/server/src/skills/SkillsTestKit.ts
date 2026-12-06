import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const FIXTURE_HOME = path.resolve(
  import.meta.dirname,
  "fixtures/pi-home"
);

export interface FixtureHome {
  readonly home: string;
  readonly agentDir: string;
  readonly piCwd: string;
  readonly project: string;
  remove(): void;
}

export const makeFixtureHome = (): FixtureHome => {
  const base = mkdtempSync(path.join(os.tmpdir(), "cairn-pi-home-"));
  const home = path.join(base, "home");

  cpSync(FIXTURE_HOME, home, { recursive: true });
  mkdirSync(path.join(home, "project", ".git"));

  const piCwd = path.join(base, "pi-cwd");

  mkdirSync(piCwd);

  return {
    home,
    agentDir: path.join(home, ".pi", "agent"),
    piCwd,
    project: path.join(home, "project"),
    remove: () => {
      rmSync(base, { recursive: true, force: true });
    },
  };
};
