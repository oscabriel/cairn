const CLAUDE_FAMILY_FIRST =
  /^claude-(?<family>[a-z]+)-(?<major>\d+)(?:-(?<minor>\d{1,2}))?$/u;

const CLAUDE_VERSION_FIRST =
  /^claude-(?<major>\d+)(?:-(?<minor>\d{1,2}))?-(?<family>[a-z]+)$/u;

const capitalized = (word: string): string =>
  `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const bareId = (modelId: string): string =>
  modelId
    .trim()
    .replace(/\[[^\]]*\]$/u, "")
    .replace(/-latest$/u, "")
    .replace(/-\d{8}$/u, "");

export const condensedModelName = (modelId: string): string => {
  const id = bareId(modelId);

  const groups =
    CLAUDE_FAMILY_FIRST.exec(id)?.groups ??
    CLAUDE_VERSION_FIRST.exec(id)?.groups;

  if (groups === undefined) {
    return id.length > 0 ? id : modelId;
  }

  const { family = "", major = "", minor } = groups;

  return `${capitalized(family)} ${minor === undefined ? major : `${major}.${minor}`}`;
};
