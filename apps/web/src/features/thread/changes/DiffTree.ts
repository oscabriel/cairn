import { Option } from "effect";

import type { ChangedEntry } from "../../../queries/ChangesWire.ts";

export interface DiffStat {
  readonly added: number;
  readonly removed: number;
}

export interface DiffTreeFolder {
  readonly _tag: "Folder";
  readonly name: string;
  readonly path: string;
  readonly stat: DiffStat;
  readonly children: ReadonlyArray<DiffTreeNode>;
}

export interface DiffTreeFile {
  readonly _tag: "File";
  readonly name: string;
  readonly path: string;
  readonly entry: ChangedEntry;
}

export type DiffTreeNode = DiffTreeFolder | DiffTreeFile;

export interface DiffTreeRow {
  readonly node: DiffTreeNode;
  readonly depth: number;
}

const COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

const byName = (left: DiffTreeNode, right: DiffTreeNode): number =>
  COLLATOR.compare(left.name, right.name);

export const statOf = (entry: ChangedEntry): DiffStat => ({
  added: Option.getOrElse(entry.added, () => 0),
  removed: Option.getOrElse(entry.removed, () => 0),
});

const summed = (stats: ReadonlyArray<DiffStat>): DiffStat => {
  let added = 0;
  let removed = 0;

  for (const stat of stats) {
    added += stat.added;
    removed += stat.removed;
  }

  return { added, removed };
};

export const totalStatOf = (entries: ReadonlyArray<ChangedEntry>): DiffStat =>
  summed(entries.map(statOf));

interface Gathering {
  readonly folders: Map<string, Gathering>;
  readonly files: Array<DiffTreeFile>;
}

const gathering = (): Gathering => ({ folders: new Map(), files: [] });

const segmentsOf = (path: string): ReadonlyArray<string> =>
  path.split("/").filter((segment) => segment !== "");

const folderAt = (parent: Gathering, name: string): Gathering => {
  const known = parent.folders.get(name);

  if (known !== undefined) {
    return known;
  }

  const made = gathering();

  parent.folders.set(name, made);

  return made;
};

const statOfNodes = (nodes: ReadonlyArray<DiffTreeNode>): DiffStat =>
  summed(
    nodes.map((node) =>
      node._tag === "Folder" ? node.stat : statOf(node.entry)
    )
  );

const folded = (folder: DiffTreeFolder): DiffTreeFolder => {
  const [only] = folder.children;

  return folder.children.length === 1 && only?._tag === "Folder"
    ? folded({
        ...only,
        name: `${folder.name}/${only.name}`,
      })
    : folder;
};

const nodesOf = (
  held: Gathering,
  prefix: string
): ReadonlyArray<DiffTreeNode> => [
  ...[...held.folders.entries()]
    .map(([name, child]): DiffTreeFolder => {
      const path = prefix === "" ? name : `${prefix}/${name}`;
      const children = nodesOf(child, path);

      return folded({
        _tag: "Folder",
        name,
        path,
        stat: statOfNodes(children),
        children,
      });
    })
    .toSorted(byName),
  ...held.files.toSorted(byName),
];

export const diffTreeOf = (
  entries: ReadonlyArray<ChangedEntry>
): ReadonlyArray<DiffTreeNode> => {
  const root = gathering();

  for (const entry of entries) {
    const segments = segmentsOf(entry.path);
    const name = segments.at(-1);

    if (name !== undefined) {
      let folder = root;

      for (const segment of segments.slice(0, -1)) {
        folder = folderAt(folder, segment);
      }

      folder.files.push({
        _tag: "File",
        name,
        path: segments.join("/"),
        entry,
      });
    }
  }

  return nodesOf(root, "");
};

export const diffTreeRows = (
  nodes: ReadonlyArray<DiffTreeNode>,
  collapsed: ReadonlySet<string>,
  depth = 0
): ReadonlyArray<DiffTreeRow> =>
  nodes.flatMap((node) => [
    { node, depth },
    ...(node._tag === "Folder" && !collapsed.has(node.path)
      ? diffTreeRows(node.children, collapsed, depth + 1)
      : []),
  ]);
