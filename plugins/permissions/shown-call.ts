import { createHash } from "node:crypto";

import type { ToolHookCall } from "@earendil-works/pi-roam/v1/worker";

type CallArguments = ToolHookCall["arguments"];

export interface ShownCall {
  readonly shown: string;
  readonly hidden: number;
}

const textOf = (tool: string, args: CallArguments): string => {
  if (tool === "bash" && typeof args.command === "string") {
    const { command, ...rest } = args;

    return Object.keys(rest).length === 0
      ? command
      : `${command}\n\n${JSON.stringify(rest, null, 2)}`;
  }

  if (tool === "write" && typeof args.content === "string") {
    const { content, ...rest } = args;

    return `${JSON.stringify(rest, null, 2)}\n\n${content}`;
  }

  return JSON.stringify(args, null, 2);
};

export const shownCall = (
  tool: string,
  args: CallArguments,
  max: number
): ShownCall => {
  const text = textOf(tool, args);

  return {
    shown: text.slice(0, max),
    hidden: Math.max(0, text.length - max),
  };
};

export const fingerprint = (
  tool: string,
  args: CallArguments,
  where: string
): string =>
  createHash("sha256")
    .update(JSON.stringify([tool, args, where]))
    .digest("hex");
