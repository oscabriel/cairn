import type { Entry } from "@cairn/protocol/Thread";
import { Option, Schema } from "effect";

export interface DiffStat {
  readonly additions: number;
  readonly deletions: number;
}

export interface TurnDiffFile extends DiffStat {
  readonly path: string;
}

export interface DiffTreeDirectory {
  readonly kind: "directory";
  readonly name: string;
  readonly path: string;
  readonly stat: DiffStat;
  readonly children: ReadonlyArray<DiffTreeNode>;
}

export interface DiffTreeFile {
  readonly kind: "file";
  readonly name: string;
  readonly path: string;
  readonly stat: DiffStat;
}

export type DiffTreeNode = DiffTreeDirectory | DiffTreeFile;

const CheckpointEntryData = Schema.Struct({
  turn: Schema.Int,
  ref: Schema.String,
  headOid: Schema.NullOr(Schema.String),
  capturedAt: Schema.Int,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      additions: Schema.Int,
      deletions: Schema.Int,
    })
  ),
  moreFiles: Schema.Int,
  userEntryId: Schema.optionalKey(Schema.Int),
});

export interface CheckpointSummary {
  readonly turn: number;
  readonly ref: string;
  readonly files: ReadonlyArray<TurnDiffFile>;
  readonly moreFiles: number;
  readonly userEntryId: Option.Option<number>;
}

const decodeEntryData = Schema.decodeUnknownOption(CheckpointEntryData);

export const checkpointSummaryOf = (
  data: Entry["data"]
): Option.Option<CheckpointSummary> =>
  Option.map(decodeEntryData(data), (decoded) => ({
    turn: decoded.turn,
    ref: decoded.ref,
    files: decoded.files,
    moreFiles: decoded.moreFiles,
    userEntryId: Option.fromUndefinedOr(decoded.userEntryId),
  }));

const COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

const byName = (left: { name: string }, right: { name: string }) =>
  COLLATOR.compare(left.name, right.name);

const segmentsOf = (path: string) =>
  path
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment.length > 0);

export const summarizeTurnDiffStats = (
  files: ReadonlyArray<TurnDiffFile>
): DiffStat => {
  let additions = 0;
  let deletions = 0;

  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }

  return { additions, deletions };
};

interface Building {
  readonly name: string;
  readonly path: string;
  additions: number;
  deletions: number;
  readonly directories: Map<string, Building>;
  readonly files: Array<DiffTreeFile>;
}

const building = (name: string, path: string): Building => ({
  name,
  path,
  additions: 0,
  deletions: 0,
  directories: new Map(),
  files: [],
});

const compact = (node: DiffTreeDirectory): DiffTreeDirectory => {
  let folded: DiffTreeDirectory = node;

  for (;;) {
    const [only] = folded.children;

    if (folded.children.length !== 1 || only?.kind !== "directory") {
      return folded;
    }

    folded = {
      kind: "directory",
      name: `${folded.name}/${only.name}`,
      path: only.path,
      stat: only.stat,
      children: only.children,
    };
  }
};

const toNodes = (directory: Building): ReadonlyArray<DiffTreeNode> => [
  ...[...directory.directories.values()].toSorted(byName).map((child) =>
    compact({
      kind: "directory",
      name: child.name,
      path: child.path,
      stat: { additions: child.additions, deletions: child.deletions },
      children: toNodes(child),
    })
  ),
  ...directory.files.toSorted(byName),
];

export const buildTurnDiffTree = (
  files: ReadonlyArray<TurnDiffFile>
): ReadonlyArray<DiffTreeNode> => {
  const root = building("", "");

  for (const file of files) {
    const segments = segmentsOf(file.path);
    const name = segments.at(-1);

    if (name === undefined) {
      continue;
    }

    const stat = { additions: file.additions, deletions: file.deletions };
    const ancestors = [root];
    let current = root;

    for (const segment of segments.slice(0, -1)) {
      const existing = current.directories.get(segment);

      const next =
        existing ??
        building(
          segment,
          current.path === "" ? segment : `${current.path}/${segment}`
        );

      if (existing === undefined) {
        current.directories.set(segment, next);
      }

      current = next;
      ancestors.push(current);
    }

    current.files.push({ kind: "file", name, path: segments.join("/"), stat });

    for (const ancestor of ancestors) {
      ancestor.additions += stat.additions;
      ancestor.deletions += stat.deletions;
    }
  }

  return toNodes(root);
};

export interface PatchLine {
  readonly kind: "added" | "removed" | "context" | "note";
  readonly oldNumber: Option.Option<number>;
  readonly newNumber: Option.Option<number>;
  readonly text: string;
}

export interface PatchHunk {
  readonly header: string;
  readonly lines: ReadonlyArray<PatchLine>;
}

export type PatchFileStatus = "added" | "deleted" | "renamed" | "modified";

export interface PatchFile {
  readonly path: string;
  readonly oldPath: Option.Option<string>;
  readonly status: PatchFileStatus;
  readonly binary: boolean;
  readonly hunks: ReadonlyArray<PatchHunk>;
  readonly stat: DiffStat;
}

const HUNK = /^@@ -(?<old>\d+)(?:,\d+)? \+(?<new>\d+)(?:,\d+)? @@/u;

const unquote = (path: string) =>
  path.startsWith('"') && path.endsWith('"')
    ? path
        .slice(1, -1)
        .replaceAll(/\\(?<escaped>[\\"tn])/gu, (_match, escaped: string) => {
          if (escaped === "t") {
            return "\t";
          }

          return escaped === "n" ? "\n" : escaped;
        })
    : path;

const stripPrefix = (path: string): Option.Option<string> => {
  const plain = unquote(path.trim());

  return plain === "/dev/null"
    ? Option.none()
    : Option.some(plain.replace(/^[ab]\//u, ""));
};

interface BuildingFile {
  path: string;
  oldPath: Option.Option<string>;
  added: boolean;
  deleted: boolean;
  renamed: boolean;
  binary: boolean;
  readonly hunks: Array<{ header: string; lines: Array<PatchLine> }>;
}

const headerLine = (file: BuildingFile, line: string): boolean => {
  if (line.startsWith("--- ")) {
    const old = stripPrefix(line.slice(4));

    if (Option.isSome(old)) {
      file.oldPath = old;
    } else {
      file.added = true;
    }

    return true;
  }

  if (line.startsWith("+++ ")) {
    const next = stripPrefix(line.slice(4));

    if (Option.isSome(next)) {
      file.path = next.value;
    } else {
      file.deleted = true;
      file.path = Option.getOrElse(file.oldPath, () => file.path);
    }

    return true;
  }

  if (line.startsWith("new file mode ")) {
    file.added = true;

    return true;
  }

  if (line.startsWith("deleted file mode ")) {
    file.deleted = true;

    return true;
  }

  if (line.startsWith("rename from ")) {
    file.oldPath = Option.some(unquote(line.slice("rename from ".length)));
    file.renamed = true;

    return true;
  }

  if (line.startsWith("rename to ")) {
    file.path = unquote(line.slice("rename to ".length));
    file.renamed = true;

    return true;
  }

  if (line.startsWith("Binary files ") || line === "GIT binary patch") {
    file.binary = true;

    return true;
  }

  return false;
};

const statusOf = (file: BuildingFile): PatchFileStatus => {
  if (file.added) {
    return "added";
  }

  if (file.deleted) {
    return "deleted";
  }

  return file.renamed ? "renamed" : "modified";
};

export const parsePatch = (patch: string): ReadonlyArray<PatchFile> => {
  const files: Array<BuildingFile> = [];
  let file: BuildingFile | undefined;
  let hunk: { header: string; lines: Array<PatchLine> } | undefined;
  let oldNumber = 0;
  let newNumber = 0;
  const lines = patch.split("\n");

  if (lines.at(-1) === "") {
    lines.pop();
  }

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const rest = line.slice("diff --git ".length);
      const middle = rest.indexOf(" b/");

      file = {
        path: unquote(middle === -1 ? rest : rest.slice(middle + 3)),
        oldPath: Option.none(),
        added: false,
        deleted: false,
        renamed: false,
        binary: false,
        hunks: [],
      };
      files.push(file);
      hunk = undefined;
      continue;
    }

    if (file === undefined || (hunk === undefined && headerLine(file, line))) {
      continue;
    }

    const match = HUNK.exec(line);

    if (match !== null) {
      oldNumber = Number(match.groups?.old);
      newNumber = Number(match.groups?.new);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }

    if (hunk === undefined) {
      continue;
    }

    const sign = line.slice(0, 1);
    const text = line.slice(1);

    if (sign === "+") {
      hunk.lines.push({
        kind: "added",
        oldNumber: Option.none(),
        newNumber: Option.some(newNumber),
        text,
      });
      newNumber += 1;
    } else if (sign === "-") {
      hunk.lines.push({
        kind: "removed",
        oldNumber: Option.some(oldNumber),
        newNumber: Option.none(),
        text,
      });
      oldNumber += 1;
    } else if (sign === "\\") {
      hunk.lines.push({
        kind: "note",
        oldNumber: Option.none(),
        newNumber: Option.none(),
        text: line.slice(2),
      });
    } else {
      hunk.lines.push({
        kind: "context",
        oldNumber: Option.some(oldNumber),
        newNumber: Option.some(newNumber),
        text,
      });
      oldNumber += 1;
      newNumber += 1;
    }
  }

  return files.map((found) => {
    const all = found.hunks.flatMap((part) => part.lines);

    return {
      path: found.path,
      oldPath: Option.filter(found.oldPath, (old) => old !== found.path),
      status: statusOf(found),
      binary: found.binary,
      hunks: found.hunks,
      stat: {
        additions: all.filter((line) => line.kind === "added").length,
        deletions: all.filter((line) => line.kind === "removed").length,
      },
    };
  });
};
