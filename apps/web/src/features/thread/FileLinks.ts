import { Option, Schema } from "effect";
import { Markdown } from "effect/ui/html";

export const FileTarget = Schema.Struct({
  path: Schema.String,
  line: Schema.Option(Schema.Finite),
  column: Schema.Option(Schema.Finite),
});

export type FileTarget = typeof FileTarget.Type;

export interface FilePosition {
  readonly path: string;
  readonly line: Option.Option<number>;
  readonly column: Option.Option<number>;
}

export interface FileFolder {
  readonly root: string;
  readonly baseDir: string;
}

export interface ResolvedLink {
  readonly target: FileTarget;
  readonly isFolder: boolean;
}

const POSITION_SUFFIX = /:(?<line>\d+)(?::(?<column>\d+))?$/u;

const POSITION_HASH = /^#L(?<line>\d+)(?:C(?<column>\d+))?$/iu;

const POSITION_ONLY = /^\d+(?::\d+)?$/u;

const RELATIVE_PREFIX = /^(?:~\/|\.{1,2}\/)/u;

const RELATIVE_FILE_PATH =
  /^(?:[A-Za-z0-9._@-]+(?: +[A-Za-z0-9._@-]+)*\/)+[A-Za-z0-9._@-]+(?: +[A-Za-z0-9._@-]+)*\/?$/u;

const RELATIVE_FILE_NAME =
  /^[A-Za-z0-9._@-]+(?: +[A-Za-z0-9._@-]+)*\.[A-Za-z0-9_-]+$/u;

const RELATIVE_FOLDER = /^[A-Za-z0-9._@-]+(?: +[A-Za-z0-9._@-]+)*\/$/u;

const EXTERNAL_SCHEME = /^(?<scheme>[A-Za-z][A-Za-z0-9+.-]*):(?<rest>.*)$/u;

const FILE_EXTENSION = /\.[A-Za-z0-9_-]+$/u;

const VERSION_SUFFIX = /\d\.\d[^.]*$/u;

const NUMERIC_DOTTED = /^\d+(?:\.\d+)+$/u;

const CODE_DISQUALIFIER = /[\s`]/u;

const POSIX_ROOTS: ReadonlyArray<string> = [
  "/Users/",
  "/home/",
  "/tmp/",
  "/var/",
  "/etc/",
  "/opt/",
  "/mnt/",
  "/srv/",
  "/usr/",
  "/root/",
  "/workspace/",
  "/workspaces/",
];

export const EXTENSIONLESS_FILES: ReadonlySet<string> = new Set([
  "Makefile",
  "makefile",
  "GNUmakefile",
  "Dockerfile",
  "Containerfile",
  "Justfile",
  "justfile",
  "Rakefile",
  "Gemfile",
  "Procfile",
  "Brewfile",
  "Caddyfile",
  "Vagrantfile",
  "Jenkinsfile",
  "BUILD",
  "WORKSPACE",
  "LICENSE",
  "LICENCE",
  "COPYING",
  "NOTICE",
  "AUTHORS",
  "CHANGELOG",
  "README",
  "CODEOWNERS",
]);

const HOSTNAME_TLDS: ReadonlySet<string> = new Set([
  "com",
  "net",
  "org",
  "io",
  "dev",
  "app",
  "ai",
  "co",
  "edu",
  "gov",
  "info",
  "xyz",
  "me",
  "tv",
  "gg",
  "run",
  "sh",
  "cloud",
  "site",
  "tech",
  "link",
]);

const COUNTRY_TLDS: ReadonlySet<string> = new Set([
  "uk",
  "de",
  "fr",
  "nl",
  "se",
  "no",
  "fi",
  "dk",
  "pl",
  "ch",
  "at",
  "be",
  "es",
  "it",
  "pt",
  "eu",
  "us",
  "ca",
  "au",
  "nz",
  "jp",
  "kr",
  "cn",
  "br",
  "mx",
  "ie",
]);

const positiveOf = (raw: string | undefined): Option.Option<number> => {
  const value = Number(raw);

  return raw !== undefined && Number.isInteger(value) && value > 0
    ? Option.some(value)
    : Option.none();
};

export const splitPosition = (raw: string, hash = ""): FilePosition => {
  const suffix = POSITION_SUFFIX.exec(raw);
  const found = suffix ?? POSITION_HASH.exec(hash);

  return {
    path: suffix === null ? raw : raw.slice(0, -suffix[0].length),
    line: positiveOf(found?.groups?.line),
    column: positiveOf(found?.groups?.column),
  };
};

export const formatPosition = (target: {
  readonly path: string;
  readonly line: Option.Option<number>;
  readonly column: Option.Option<number>;
}): string =>
  Option.match(target.line, {
    onNone: () => target.path,
    onSome: (line) =>
      Option.match(target.column, {
        onNone: () => `${target.path}:${String(line)}`,
        onSome: (column) => `${target.path}:${String(line)}:${String(column)}`,
      }),
  });

const decoded = (value: string): string =>
  Option.getOrElse(
    Option.liftThrowable(() => decodeURIComponent(value))(),
    () => value
  );

const looksLikeHostname = (segment: string, hasPosition: boolean): boolean => {
  if (segment.startsWith(".")) {
    return false;
  }

  const lowered = segment.toLowerCase();

  if (lowered === "localhost" || NUMERIC_DOTTED.test(segment)) {
    return true;
  }

  const labels = lowered.split(".");
  const last = labels.at(-1) ?? "";

  if (labels.length < 2) {
    return false;
  }

  return HOSTNAME_TLDS.has(last) || (!hasPosition && COUNTRY_TLDS.has(last));
};

export const inlineCodeCandidate = (
  code: string
): Option.Option<FilePosition> => {
  const trimmed = code.trim();

  if (
    trimmed === "" ||
    trimmed.length > 400 ||
    CODE_DISQUALIFIER.test(trimmed)
  ) {
    return Option.none();
  }

  const hasPosition = POSITION_SUFFIX.test(trimmed);

  if (!hasPosition && !trimmed.includes("/")) {
    return Option.none();
  }

  if (trimmed.includes("://")) {
    return Option.none();
  }

  const explicit = RELATIVE_PREFIX.test(trimmed) || trimmed.startsWith("/");

  if (!explicit) {
    const withoutPosition = trimmed.replace(POSITION_SUFFIX, "");
    const first = withoutPosition.split("/")[0] ?? withoutPosition;
    const basename =
      withoutPosition.replace(/\/+$/u, "").split("/").at(-1) ?? "";

    if (
      looksLikeHostname(first, hasPosition) ||
      VERSION_SUFFIX.test(basename) ||
      (!hasPosition &&
        !FILE_EXTENSION.test(basename) &&
        !EXTENSIONLESS_FILES.has(basename) &&
        !withoutPosition.endsWith("/"))
    ) {
      return Option.none();
    }
  }

  return Option.some(splitPosition(trimmed));
};

const looksLikePosixPath = (raw: string): boolean => {
  if (POSIX_ROOTS.some((prefix) => raw.startsWith(prefix))) {
    return true;
  }

  if (POSITION_SUFFIX.test(raw)) {
    return true;
  }

  const basename = raw.slice(raw.lastIndexOf("/") + 1);

  return EXTENSIONLESS_FILES.has(basename) || FILE_EXTENSION.test(basename);
};

const looksLikeFilePath = (path: string, authored: string): boolean => {
  if (RELATIVE_PREFIX.test(path)) {
    return true;
  }

  if (path.startsWith("/")) {
    return looksLikePosixPath(authored);
  }

  return (
    EXTENSIONLESS_FILES.has(path) ||
    RELATIVE_FILE_PATH.test(path) ||
    RELATIVE_FILE_NAME.test(path) ||
    RELATIVE_FOLDER.test(path)
  );
};

const hasExternalScheme = (path: string): boolean => {
  const found = EXTERNAL_SCHEME.exec(path)?.groups;

  if (found === undefined) {
    return false;
  }

  const rest = found.rest ?? "";

  return rest.startsWith("//") || !POSITION_ONLY.test(rest);
};

interface Source {
  readonly path: string;
  readonly hash: string;
}

const fileUrlSource = (href: string): Option.Option<Source> =>
  Option.flatMap(
    Option.liftThrowable(() => new URL(href))(),
    (url): Option.Option<Source> =>
      url.protocol === "file:" &&
      (url.hostname === "" || url.hostname === "localhost") &&
      url.pathname !== ""
        ? Option.some({ path: url.pathname, hash: url.hash })
        : Option.none()
  );

const splitSearchAndHash = (value: string): Source => {
  const hashAt = value.indexOf("#");
  const withSearch = hashAt === -1 ? value : value.slice(0, hashAt);
  const queryAt = withSearch.indexOf("?");

  return {
    path: queryAt === -1 ? withSearch : withSearch.slice(0, queryAt),
    hash: hashAt === -1 ? "" : value.slice(hashAt),
  };
};

const unbracketed = (href: string): string => {
  const trimmed = href.trim();

  return trimmed.startsWith("<") && trimmed.endsWith(">")
    ? trimmed.slice(1, -1)
    : trimmed;
};

export const linkDestinationCandidate = (
  href: string
): Option.Option<FilePosition> => {
  const normalized = unbracketed(href);

  if (
    normalized === "" ||
    normalized.startsWith("#") ||
    normalized.startsWith("//")
  ) {
    return Option.none();
  }

  const isFileUrl = normalized.toLowerCase().startsWith("file:");
  const source = isFileUrl
    ? fileUrlSource(normalized)
    : Option.some(splitSearchAndHash(normalized));

  return Option.flatMap(source, ({ path: rawPath, hash }) => {
    const path = decoded(rawPath.trim());

    if (path === "" || (!isFileUrl && hasExternalScheme(path))) {
      return Option.none();
    }

    const position = splitPosition(path, decoded(hash.trim()));

    return looksLikeFilePath(position.path, path)
      ? Option.some(position)
      : Option.none();
  });
};

export const normalizedSegments = (absolute: string): Array<string> => {
  const kept: Array<string> = [];

  for (const segment of absolute.split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }

    if (segment === "..") {
      kept.pop();
    } else {
      kept.push(segment);
    }
  }

  return kept;
};

const homeOf = (root: string): Option.Option<string> =>
  Option.fromNullishOr(/^\/(?:home|Users)\/[^/]+/u.exec(root)?.[0]);

const absoluteOf = (raw: string, folder: FileFolder): Option.Option<string> => {
  if (raw.startsWith("~/")) {
    return Option.map(homeOf(folder.root), (home) => `${home}${raw.slice(1)}`);
  }

  if (raw.startsWith("/")) {
    return Option.some(raw);
  }

  return Option.some(`${folder.root}/${folder.baseDir}/${raw}`);
};

export const resolveInFolder = (
  position: FilePosition,
  folder: FileFolder
): Option.Option<ResolvedLink> =>
  Option.flatMap(absoluteOf(position.path, folder), (absolute) => {
    const root = normalizedSegments(folder.root);
    const target = normalizedSegments(absolute);
    const inside =
      target.length >= root.length &&
      root.every((segment, index) => target[index] === segment);

    return inside
      ? Option.some({
          target: {
            path: target.slice(root.length).join("/"),
            line: position.line,
            column: position.column,
          },
          isFolder:
            position.path.endsWith("/") || target.length === root.length,
        })
      : Option.none();
  });

export const parentOf = (path: string): string => {
  const at = path.lastIndexOf("/");

  return at === -1 ? "" : path.slice(0, at);
};

export const basenameOf = (path: string, root: string): string =>
  path === ""
    ? (normalizedSegments(root).at(-1) ?? "/")
    : path.slice(path.lastIndexOf("/") + 1);

export const fullPathOf = (root: string, path: string): string =>
  path === "" ? root : `${root.replace(/\/+$/u, "")}/${path}`;

export const relativePathText = (target: FileTarget): string =>
  formatPosition({ ...target, path: target.path === "" ? "." : target.path });

export const fullPathText = (root: string, target: FileTarget): string =>
  formatPosition({ ...target, path: fullPathOf(root, target.path) });

export const folderOf = (target: FileTarget): FileTarget => ({
  path: parentOf(target.path),
  line: Option.none(),
  column: Option.none(),
});

export const parentSuffixes = (
  paths: ReadonlyArray<string>
): ReadonlyMap<string, string> => {
  const groups = new Map<string, Set<string>>();

  for (const path of paths) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const group = groups.get(name) ?? new Set<string>();

    group.add(path);
    groups.set(name, group);
  }

  const suffixes = new Map<string, string>();

  for (const group of groups.values()) {
    const members = [...group];

    if (members.length < 2) {
      continue;
    }

    const parents = new Map(
      members.map((path) => [path, path.split("/").slice(0, -1)] as const)
    );

    for (const path of members) {
      const segments = parents.get(path) ?? [];
      const clashes = (depth: number) =>
        members.some(
          (other) =>
            other !== path &&
            (parents.get(other) ?? []).slice(-depth).join("/") ===
              segments.slice(-depth).join("/")
        );
      let depth = 1;

      while (depth < segments.length && clashes(depth)) {
        depth += 1;
      }

      if (segments.length > 0) {
        suffixes.set(path, segments.slice(-depth).join("/"));
      }
    }
  }

  return suffixes;
};

const cleanLabel = (value: string): string =>
  value.replace(/^\.\//u, "").replace(/\/+$/u, "");

export const isLabelOf = (label: string, target: FileTarget): boolean => {
  const shown = splitPosition(label.trim());
  const name = cleanLabel(shown.path);
  const lineDiffers = Option.isSome(shown.line)
    ? !Option.contains(target.line, shown.line.value)
    : false;

  return (
    !lineDiffers &&
    (name === "" ||
      target.path === name ||
      target.path.endsWith(`/${name}`) ||
      name.endsWith(`/${target.path}`))
  );
};

const FENCE = /^ {0,3}(?<marker>`{3,}|~{3,})/u;

const LINK_DESTINATION =
  /\]\((?<space>\s*)(?<destination><[^<>\n]*>|[^\s()<>]+)(?=\s*(?:"[^"\n]*"|'[^'\n]*')?\s*\))/gu;

export type DestinationRewrite = (destination: string) => Option.Option<string>;

export const rewriteFileDestination: DestinationRewrite = (destination) => {
  const inner = unbracketed(destination);

  if (Markdown.isAllowedUrl(inner)) {
    return Option.none();
  }

  return Option.map(linkDestinationCandidate(inner), (position) => {
    const path = position.path.startsWith("/")
      ? position.path
      : `./${position.path}`;
    const shown = formatPosition({ ...position, path });

    return `<${shown.replaceAll(">", "%3E")}>`;
  });
};

const rewriteProse = (prose: string, rewrite: DestinationRewrite): string =>
  prose.replaceAll(
    LINK_DESTINATION,
    (whole, _space: string, destination: string) =>
      Option.match(rewrite(destination), {
        onNone: () => whole,
        onSome: (replaced) => whole.replace(destination, replaced),
      })
  );

const rewriteLine = (line: string, rewrite: DestinationRewrite): string => {
  let rewritten = "";
  let at = 0;

  while (at < line.length) {
    const tick = line.indexOf("`", at);

    if (tick === -1) {
      return rewritten + rewriteProse(line.slice(at), rewrite);
    }

    let run = tick;

    while (line[run] === "`") {
      run += 1;
    }

    const fence = line.slice(tick, run);
    const close = line.indexOf(fence, run);

    if (close === -1) {
      return rewritten + rewriteProse(line.slice(at), rewrite);
    }

    rewritten +=
      rewriteProse(line.slice(at, tick), rewrite) +
      line.slice(tick, close + fence.length);
    at = close + fence.length;
  }

  return rewritten;
};

export const rewriteLinkDestinations = (
  markdown: string,
  rewrite: DestinationRewrite
): string => {
  if (!markdown.includes("](")) {
    return markdown;
  }

  let open: Option.Option<string> = Option.none();

  return markdown
    .split("\n")
    .map((line) => {
      const marker = FENCE.exec(line)?.groups?.marker;

      if (Option.isSome(open)) {
        if (
          marker !== undefined &&
          marker.startsWith(open.value.charAt(0)) &&
          marker.length >= open.value.length
        ) {
          open = Option.none();
        }

        return line;
      }

      if (marker !== undefined) {
        open = Option.some(marker);

        return line;
      }

      return rewriteLine(line, rewrite);
    })
    .join("\n");
};

export const rewriteFileLinks = (markdown: string): string =>
  rewriteLinkDestinations(markdown, rewriteFileDestination);
