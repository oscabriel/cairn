import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

const brain = process.env.CAIRN_DEV_BRAIN;

const LOOK_CATALOGUE = "/src/ui/catalogue/index.html";

const lookCatalogue = (): Plugin => ({
  name: "cairn-look-catalogue",
  apply: "serve",
  configureServer: (server) => {
    server.middlewares.use((request, _response, next) => {
      const url = request.url ?? "";

      if (/^\/__look\/?(?:\?|$)/u.test(url)) {
        request.url = `${LOOK_CATALOGUE}${url.slice(url.search(/\?|$/u))}`;
      }

      next();
    });
  },
});

const proxy =
  brain === undefined
    ? {}
    : {
        "/_cairn": { target: brain },
        "/api": { target: brain },
        "/ws": { target: brain, ws: true },
      };

const ENTRY_CHUNK = { name: "index", tags: ["$initial" as const] };

export default defineConfig({
  build: {
    outDir: "dist",
    target: "es2023",
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [ENTRY_CHUNK],
          includeDependenciesRecursively: false,
        },
      },
    },
  },
  plugins: [tailwindcss(), lookCatalogue()],
  server: { host: "127.0.0.1", port: 0, proxy },
});
