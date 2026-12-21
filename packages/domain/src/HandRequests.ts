import { Schema } from "effect";

import {
  HandConfig,
  HandFolderInfo,
  HandHome,
  HandHost,
  HandProgramPath,
  HandReach,
  HandReadiness,
  HandStatus,
  HandSystem,
  HandTitle,
} from "./HandStatus.ts";
import { ProjectId } from "./Ids.ts";
import { DisplayText, HandName, HandPath, Title } from "./Types.ts";

export const HANDS_PROBE_PATH = "/api/hands/probe";

export const HANDS_DISCOVER_PATH = "/api/hands/discover";

export const HANDS_REGISTER_PATH = "/api/hands/register";

export const HANDS_UPDATE_PATH = "/api/hands/update";

export const HANDS_REMOVE_PATH = "/api/hands/remove";

export const HANDS_CHECK_PATH = "/api/hands/check";

export const HANDS_SET_FOLDER_PATH = "/api/hands/folder/set";

export const HANDS_CLEAR_FOLDER_PATH = "/api/hands/folder/clear";

export const HANDS_BROWSE_FOLDERS_PATH = "/api/hands/folder/browse";

export const ProbeHandRequest = Schema.Struct(HandConfig.fields);

export const RegisterHandRequest = Schema.Struct({
  name: HandName,
  title: HandTitle,
  ...HandConfig.fields,
});

export const UpdateHandRequest = Schema.Struct({
  name: HandName,
  title: Schema.optionalKey(HandTitle),
  host: Schema.optionalKey(HandHost),
  runtime: Schema.optionalKey(HandProgramPath),
  agent: Schema.optionalKey(HandProgramPath),
  home: Schema.optionalKey(HandHome),
});

export const NamedHandRequest = Schema.Struct({ name: HandName });

export const RemoveHandRequest = Schema.Struct({
  name: HandName,
  force: Schema.optionalKey(Schema.Boolean),
});

export const DiscoverHandRequest = Schema.Struct({ host: HandHost });

export const HandDiscovery = Schema.Struct({
  host: HandHost,
  reach: HandReach,
  detail: Schema.OptionFromNullOr(DisplayText),
  system: Schema.OptionFromNullOr(HandSystem),
  runtimes: Schema.Array(HandProgramPath),
  agents: Schema.Array(HandProgramPath),
});

export type HandDiscovery = typeof HandDiscovery.Type;

export const SetHandFolderRequest = Schema.Struct({
  name: HandName,
  projectId: ProjectId,
  folder: HandPath,
});

export const ClearHandFolderRequest = Schema.Struct({
  name: HandName,
  projectId: ProjectId,
});

export const BrowseHandFoldersRequest = Schema.Struct({
  name: HandName,
  folder: Schema.optionalKey(HandPath),
});

export const HandFolderListing = Schema.Struct({
  name: HandName,
  path: HandPath,
  parent: Schema.OptionFromNullOr(HandPath),
  folders: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      path: HandPath,
      isRepo: Schema.Boolean,
    })
  ),
  hasMore: Schema.Boolean,
});

export type HandFolderListing = typeof HandFolderListing.Type;

export const HandCheckAnswer = Schema.Struct({
  status: HandStatus,
  readiness: HandReadiness,
});

export const HandAnswer = Schema.Struct({
  name: HandName,
  title: Title,
  ...HandCheckAnswer.fields,
});

export const HandFolderAnswer = Schema.Struct({
  name: HandName,
  projectId: ProjectId,
  found: HandFolderInfo,
});

export const HandRefusalCode = Schema.Literals([
  "bad_request",
  "hand_exists",
  "hand_name_taken",
  "hand_not_found",
  "hand_removed",
  "hand_busy",
  "hand_unconfirmed",
  "hand_unreachable",
  "hand_untrusted",
  "hand_unknown",
  "hand_changed",
  "project_not_found",
  "folder_missing",
  "folder_not_directory",
  "folder_unreadable",
  "folder_unknown",
  "hand_failed",
]);

export type HandRefusalCode = typeof HandRefusalCode.Type;
