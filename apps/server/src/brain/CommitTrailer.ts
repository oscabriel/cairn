import { ThreadId } from "@cairn/protocol/Ids";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";

import { ThreadMeta } from "./CairnDocs.ts";

export const COMMIT_TRAILER = "Cairn-Thread";

export const TRAILER_HOOK = "cairn-prepare-commit-msg";

export const MIN_TRAILER_GIT = { major: 2, minor: 54 } as const;

export interface GitVersion {
  readonly major: number;
  readonly minor: number;
}

export const parseGitVersion = (output: string): Option.Option<GitVersion> => {
  const match = /git version (?<major>\d+)\.(?<minor>\d+)/u.exec(output);

  return Option.map(Option.fromNullishOr(match?.groups), (groups) => ({
    major: Number(groups.major),
    minor: Number(groups.minor),
  }));
};

export const supportsTrailer = (version: GitVersion) =>
  version.major > MIN_TRAILER_GIT.major ||
  (version.major === MIN_TRAILER_GIT.major &&
    version.minor >= MIN_TRAILER_GIT.minor);

export const trailerCommand = (threadId: ThreadId) =>
  `git interpret-trailers --in-place --if-exists replace --trailer '${COMMIT_TRAILER}: ${threadId}' "$1" #`;

const configCount = (env: Readonly<Record<string, string>>) => {
  const count = Number(env.GIT_CONFIG_COUNT ?? "0");

  return Number.isSafeInteger(count) && count > 0 ? count : 0;
};

export const withTrailerHook = (
  env: Readonly<Record<string, string>>,
  threadId: ThreadId
) => {
  const first = configCount(env);

  return {
    ...env,
    [`GIT_CONFIG_KEY_${first}`]: `hook.${TRAILER_HOOK}.event`,
    [`GIT_CONFIG_VALUE_${first}`]: "prepare-commit-msg",
    [`GIT_CONFIG_KEY_${first + 1}`]: `hook.${TRAILER_HOOK}.command`,
    [`GIT_CONFIG_VALUE_${first + 1}`]: trailerCommand(threadId),
    GIT_CONFIG_COUNT: String(first + 2),
  };
};

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export const threadOfCall = async (
  api: Pick<ToolExecutionApi, "snapshot" | "conversationId">,
  context: ChordContext
): Promise<Option.Option<ThreadId>> => {
  const meta = await api.snapshot(ThreadMeta, api.conversationId, context);

  return decodeThreadId(meta?.threadId);
};
