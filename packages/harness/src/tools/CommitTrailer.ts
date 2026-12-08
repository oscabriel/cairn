import type { ThreadId } from "@cairn/domain/Ids";

export const COMMIT_TRAILER = "Cairn-Thread";

export const TRAILER_HOOK = "cairn-prepare-commit-msg";

export const trailerCommand = (threadId: ThreadId): string =>
  `git interpret-trailers --in-place --if-exists replace --trailer '${COMMIT_TRAILER}: ${threadId}' "$1" #`;

const configCount = (env: Readonly<Record<string, string>>): number => {
  const count = Number(env.GIT_CONFIG_COUNT ?? "0");

  return Number.isSafeInteger(count) && count > 0 ? count : 0;
};

export const withTrailerHook = (
  env: Readonly<Record<string, string>>,
  threadId: ThreadId
): Readonly<Record<string, string>> => {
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
