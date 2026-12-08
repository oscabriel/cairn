import { Option } from "effect";

export interface GitHubRepo {
  readonly owner: string;
  readonly name: string;
  readonly cloneUrls: ReadonlyArray<string>;
}

const OWNER = "(?<owner>[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)";

const NAME = "(?<name>[A-Za-z0-9._-]+?)";

const WEB_ADDRESS = new RegExp(
  `^(?:https?://)?(?:www\\.)?github\\.com/${OWNER}/${NAME}(?:\\.git)?(?:[/?#].*)?$`,
  "u"
);

const SSH_ADDRESS = new RegExp(
  `^(?:ssh://)?git@github\\.com[:/]${OWNER}/${NAME}(?:\\.git)?/?$`,
  "u"
);

const SHORT_ADDRESS = new RegExp(`^${OWNER}/${NAME}(?:\\.git)?$`, "u");

const RESERVED_NAMES: ReadonlySet<string> = new Set([".", ".."]);

const repoOf = (
  match: RegExpExecArray | null,
  prefersSsh: boolean
): Option.Option<GitHubRepo> => {
  const owner = match?.groups?.owner;
  const name = match?.groups?.name;

  if (owner === undefined || name === undefined || RESERVED_NAMES.has(name)) {
    return Option.none();
  }

  const https = `https://github.com/${owner}/${name}.git`;
  const ssh = `git@github.com:${owner}/${name}.git`;

  return Option.some({
    owner,
    name,
    cloneUrls: prefersSsh ? [ssh, https] : [https, ssh],
  });
};

export const parseGitHubRepo = (address: string): Option.Option<GitHubRepo> => {
  const typed = address.trim();

  return Option.orElse(repoOf(SSH_ADDRESS.exec(typed), true), () =>
    Option.orElse(repoOf(WEB_ADDRESS.exec(typed), false), () =>
      repoOf(SHORT_ADDRESS.exec(typed), false)
    )
  );
};
