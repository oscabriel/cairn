import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const brain = process.env.CAIRN_DEV_BRAIN;

const proxy =
  brain === undefined
    ? {}
    : {
        "/api": { target: brain, ws: true },
        "/health": { target: brain },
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
  plugins: [tailwindcss()],
  server: { host: "127.0.0.1", port: 0, proxy },
});
