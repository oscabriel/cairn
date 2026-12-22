import type { Api, Model, Usage } from "@earendil-works/pi-ai";
import { calculateCost } from "@earendil-works/pi-roam/v1/worker";

import type { SdkUsage } from "./ClaudeEvents.ts";

const present = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined;

export const applyUsage = (
  model: Model<Api>,
  usage: Usage,
  frame: SdkUsage
): void => {
  if (present(frame.input_tokens)) {
    usage.input = frame.input_tokens;
  }

  if (present(frame.output_tokens)) {
    usage.output = frame.output_tokens;
  }

  if (present(frame.cache_read_input_tokens)) {
    usage.cacheRead = frame.cache_read_input_tokens;
  }

  if (present(frame.cache_creation_input_tokens)) {
    usage.cacheWrite = frame.cache_creation_input_tokens;
  }

  const oneHour = frame.cache_creation?.ephemeral_1h_input_tokens;

  if (present(oneHour)) {
    usage.cacheWrite1h = oneHour;
  }

  const thinking = frame.output_tokens_details?.thinking_tokens;

  if (present(thinking)) {
    usage.reasoning = thinking;
  }

  usage.totalTokens =
    usage.input + usage.output + usage.cacheRead + usage.cacheWrite;

  calculateCost(model, usage);
};

export const emptyUsage = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});
