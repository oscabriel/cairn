import path from "node:path";

import { Effect, Layer } from "effect";

import { ServerConfig } from "../Config.ts";
import { Database } from "./Database.ts";
import { migrations } from "./Migrations.ts";

export const DatabaseLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig;

    return Database.layerRollingCopy(config.backupCopyDir).pipe(
      Layer.provideMerge(
        Database.layer({
          filename: path.join(config.dataDir, "cairn.sqlite"),
          migrations,
        })
      )
    );
  })
);
