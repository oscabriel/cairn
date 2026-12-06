import { Effect, Layer } from "effect";

import type { CairnExtension } from "../brain/Extensions.ts";
import { homeDirectory } from "../Config.ts";
import { cairnSectionExtension } from "./CairnSectionExtension.ts";
import { contextExtension } from "./ContextExtension.ts";
import { ProjectContext } from "./ProjectContext.ts";
import { SkillCatalog } from "./SkillCatalog.ts";
import { skillsExtension } from "./SkillsExtension.ts";

export const skillExtensionSources: ReadonlyArray<
  Effect.Effect<CairnExtension>
> = [Effect.succeed(cairnSectionExtension), skillsExtension, contextExtension];

export const Skills = {
  live: Layer.mergeAll(SkillCatalog.layer, ProjectContext.layer),
  local: Layer.mergeAll(
    Layer.unwrap(Effect.map(homeDirectory, SkillCatalog.layerProjectOnly)),
    ProjectContext.layerWorkspaceOnly
  ),
};
