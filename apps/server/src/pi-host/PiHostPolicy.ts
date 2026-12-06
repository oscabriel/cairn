import path from "node:path";

import { Data, Option } from "effect";

export type InstanceScope = "brain" | "folder";

export interface PiHostDirs {
  readonly root: string;
  readonly empty: string;
}

export const piHostDirs = (root: string): PiHostDirs => ({
  root,
  empty: path.join(root, "empty"),
});

export interface PiPackagePolicy {
  readonly name: string;
  readonly versions: ReadonlyArray<string>;
  readonly scope: InstanceScope;
  readonly flags: (dirs: PiHostDirs) => ReadonlyMap<string, boolean | string>;
  readonly env: (dirs: PiHostDirs) => ReadonlyMap<string, string>;
  readonly dropped: ReadonlyArray<string>;
}

export interface PiHostPolicy {
  readonly packages: ReadonlyArray<PiPackagePolicy>;
  readonly safeTools: ReadonlySet<string>;
  readonly folderInstances: number;
}

const noFlags = () => new Map<string, boolean | string>();

const noEnv = () => new Map<string, string>();

const webAccess: PiPackagePolicy = {
  name: "pi-web-access",
  versions: ["0.46.x", "0.47.x", "0.48.x"],
  scope: "brain",
  flags: noFlags,
  env: (dirs) =>
    new Map([["PI_WEB_ACCESS_CACHE_ROOT", path.join(dirs.root, "web-cache")]]),
  dropped: ["web_enable"],
};

const fff: PiPackagePolicy = {
  name: "@ff-labs/pi-fff",
  versions: ["0.11.x"],
  scope: "folder",
  flags: (dirs) =>
    new Map<string, boolean | string>([
      ["fff-mode", "tools-only"],
      ["fff-frecency-db", path.join(dirs.root, "fff", "frecency")],
      ["fff-history-db", path.join(dirs.root, "fff", "history")],
      ["fff-enable-home-scan", false],
      ["fff-enable-root-scan", false],
    ]),
  env: noEnv,
  dropped: [],
};

export const PI_HOST_POLICY: PiHostPolicy = {
  packages: [webAccess, fff],
  safeTools: new Set([
    "web_search",
    "source_check",
    "fetch_content",
    "get_search_content",
    "ffgrep",
    "fffind",
  ]),
  folderInstances: 4,
};

const RANGE = /^(?<major>\d+)\.(?<minor>\d+)\.x$/u;

const VERSION = /^(?<major>\d+)\.(?<minor>\d+)\.\d+(?:[-+].*)?$/u;

export const versionInRange = (version: string, range: string): boolean => {
  const wanted = RANGE.exec(range)?.groups;
  const found = VERSION.exec(version)?.groups;

  return (
    wanted !== undefined &&
    found !== undefined &&
    wanted.major === found.major &&
    wanted.minor === found.minor
  );
};

export type PackageDecision = Data.TaggedEnum<{
  Allowed: { readonly policy: PiPackagePolicy };
  NotAllowed: { readonly name: string };
  OutOfRange: { readonly policy: PiPackagePolicy; readonly version: string };
}>;

export const PackageDecision = Data.taggedEnum<PackageDecision>();

export const decidePackage = (
  policy: PiHostPolicy,
  name: string,
  version: Option.Option<string>
): PackageDecision => {
  const named = policy.packages.find((entry) => entry.name === name);

  if (named === undefined) {
    return PackageDecision.NotAllowed({ name });
  }

  const found = Option.getOrElse(version, () => "unknown");

  return named.versions.some((range) => versionInRange(found, range))
    ? PackageDecision.Allowed({ policy: named })
    : PackageDecision.OutOfRange({ policy: named, version: found });
};

export const replayOf = (
  policy: PiHostPolicy,
  toolName: string
): "safe" | "unsafe" => (policy.safeTools.has(toolName) ? "safe" : "unsafe");
