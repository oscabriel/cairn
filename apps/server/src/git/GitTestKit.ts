import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const isolateGitEnvironment = () => {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("GIT_")) {
      Reflect.deleteProperty(process.env, name);
    }
  }

  const globalConfig = path.join(
    mkdtempSync(path.join(tmpdir(), "cairn-git-kit-")),
    "gitconfig"
  );

  writeFileSync(
    globalConfig,
    "[core]\n\texcludesFile = /dev/null\n\tattributesFile = /dev/null\n"
  );

  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
};
