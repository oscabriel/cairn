import { AddProject, Project } from "@cairn/domain/aggregates/Project";
import {
  SetAllowedOrigins,
  Settings,
  UpdateSettings,
} from "@cairn/domain/aggregates/Settings";
import { asSystem } from "@cairn/domain/AsSystem";
import { BRAIN_KEY, ProjectId } from "@cairn/domain/Ids";
import { isOrigin, Title } from "@cairn/domain/Types";
import { Effect, FileSystem, Option } from "effect";

import type { ResolvedBrainConfig } from "../config/BrainConfig.ts";
import { DomainAccess } from "./DomainAccess.ts";

export const SCRATCH_PROJECT_ID = ProjectId.make("scratch");

export const SCRATCH_TITLE = Title.make("Scratch");

export const SEED_ACTOR = "boot";

export const seedScratchProject = Effect.fn("BootSeed.seedScratchProject")(
  function* (config: ResolvedBrainConfig) {
    const access = yield* DomainAccess;
    const fs = yield* FileSystem.FileSystem;

    yield* fs.makeDirectory(config.paths.scratch, { recursive: true });
    yield* access.run(
      Effect.gen(function* () {
        const projects = yield* Project;
        const current = yield* projects.get(SCRATCH_PROJECT_ID);

        if (current._tag === "Active") {
          return;
        }

        yield* projects
          .send(
            new AddProject({
              projectId: SCRATCH_PROJECT_ID,
              title: SCRATCH_TITLE,
              root: config.paths.scratch,
              isScratch: true,
            })
          )
          .pipe(
            asSystem(SEED_ACTOR),
            Effect.catchTag("ProjectExists", () =>
              Effect.logDebug("another boot added the scratch project first")
            )
          );
      })
    );
  }
);

export const seedSettings = Effect.fn("BootSeed.seedSettings")(function* (
  config: ResolvedBrainConfig
) {
  const access = yield* DomainAccess;

  yield* access.run(
    Effect.gen(function* () {
      const settings = yield* Settings;
      const current = yield* settings.get(BRAIN_KEY);

      if (Option.isNone(current.brainId)) {
        yield* settings
          .send(
            new UpdateSettings({
              brainId: Option.some(config.brainId),
              name: Option.some(Option.some(config.name)),
              defaultModel: Option.none(),
              titleModel: Option.none(),
              judgeModel: Option.none(),
              defaultBudget: Option.none(),
              bridgeEnabled: Option.none(),
              bridgeSlotCap: Option.none(),
            })
          )
          .pipe(asSystem(SEED_ACTOR));
      }

      const origins = config.allowedOrigins.filter(isOrigin);

      if (current.allowedOrigins.length === 0 && origins.length > 0) {
        yield* settings
          .send(new SetAllowedOrigins({ origins }))
          .pipe(asSystem(SEED_ACTOR));
      }
    })
  );
});

export const seedBrain = Effect.fn("BootSeed.seedBrain")(function* (
  config: ResolvedBrainConfig
) {
  yield* seedSettings(config).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("could not seed the brain's settings", cause)
    )
  );
  yield* seedScratchProject(config).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("could not seed the scratch project", cause)
    )
  );
});
