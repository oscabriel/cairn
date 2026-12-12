import { spawnSync } from "node:child_process";

import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

const brain = process.env.CAIRN_DEV_BRAIN;

const proxy =
  brain === undefined
    ? {}
    : {
        "/api": { target: brain, ws: true },
        "/health": { target: brain },
      };

const commitOf = (): string | undefined => {
  const found = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: import.meta.dirname,
    encoding: "utf-8",
  });

  return found.status === 0 ? found.stdout.trim() : undefined;
};

const WEB_BUILD = process.env.CAIRN_WEB_BUILD ?? commitOf();

const WEB_BUILD_FILE = "cairn-build.json";

const webBuildFile: Plugin = {
  name: "cairn-web-build",
  apply: "build",
  generateBundle() {
    if (WEB_BUILD === undefined) {
      return;
    }

    this.emitFile({
      type: "asset",
      fileName: WEB_BUILD_FILE,
      source: JSON.stringify({ build: WEB_BUILD }),
    });
  },
};

const ENTRY_CHUNK = { name: "index", tags: ["$initial" as const] };

const FONT_FILE = /\.(?:woff2?|ttf|otf)$/u;

export default defineConfig({
  build: {
    outDir: "dist",
    target: "es2023",
    assetsInlineLimit: (filePath: string) =>
      FONT_FILE.test(filePath) ? false : undefined,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [ENTRY_CHUNK],
          includeDependenciesRecursively: false,
        },
      },
    },
  },
  define:
    WEB_BUILD === undefined
      ? {}
      : { "import.meta.env.CAIRN_WEB_BUILD": JSON.stringify(WEB_BUILD) },
  plugins: [tailwindcss(), webBuildFile],
  server: { host: "127.0.0.1", port: 0, proxy },
});
