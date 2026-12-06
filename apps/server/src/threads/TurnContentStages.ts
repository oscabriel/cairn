import { attachmentStage } from "../attachments/AttachmentStage.ts";
import { skillExpansionStage } from "../skills/SkillExpansionStage.ts";
import { TurnContent, textStage } from "./TurnContent.ts";

export const turnContentStages = [
  textStage,
  skillExpansionStage,
  attachmentStage,
];

export const TurnContentLive = TurnContent.layerFrom(turnContentStages);
