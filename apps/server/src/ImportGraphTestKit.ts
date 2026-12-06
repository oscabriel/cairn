import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const SERVER_SOURCE = import.meta.dirname;

export const REPO = path.join(SERVER_SOURCE, "..", "..", "..");

const STATEMENT =
  /^\s*(?<verb>import|export)\s+(?<type>type\s+)?(?<clause>[^;]*?)\s+from\s+"(?<specifier>[^"]+)";/gmu;

const typesOnly = (clause: string) => {
  const names = /^\{(?<names>[^}]*)\}$/u.exec(clause.trim())?.groups?.names;

  if (names === undefined) {
    return false;
  }

  const named = names
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

  return named.length > 0 && named.every((name) => name.startsWith("type "));
};

const resolve = (from: string, specifier: string): string | undefined => {
  if (specifier.startsWith(".")) {
    return path.normalize(path.join(path.dirname(from), specifier));
  }

  const workspace = /^@cairn\/(?<pkg>[a-z-]+)\/(?<module>.+)$/u.exec(
    specifier
  )?.groups;

  if (workspace?.pkg === undefined || workspace.module === undefined) {
    return undefined;
  }

  return path.join(
    REPO,
    "packages",
    workspace.pkg,
    "src",
    `${workspace.module}.ts`
  );
};

export const valueImports = (file: string): ReadonlyArray<string> =>
  [...readFileSync(file, "utf-8").matchAll(STATEMENT)].flatMap((match) => {
    const { type, clause, specifier } = match.groups ?? {};

    if (
      type !== undefined ||
      clause === undefined ||
      specifier === undefined ||
      typesOnly(clause)
    ) {
      return [];
    }

    const target = resolve(file, specifier);

    return target === undefined ? [] : [target];
  });

export const sourceFiles = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sourceFiles(full);
    }

    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [full]
      : [];
  });

export const closure = (entry: string): ReadonlyMap<string, string> => {
  const loadedBy = new Map<string, string>([[entry, entry]]);
  const pending = [entry];

  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    for (const target of valueImports(file)) {
      if (!loadedBy.has(target)) {
        loadedBy.set(target, file);
        pending.push(target);
      }
    }
  }

  return loadedBy;
};

const TEST_DOUBLE =
  /(?:Fake|Faux|Fixture|fixtures\/|Kit\.ts$|TestLayer|Stub|Mock|Scripted|\/Dev[A-Z]|Demo|conformance\/|\.test\.ts$)/u;

export const isTestDoubleUnder = (root: string) => (file: string) =>
  TEST_DOUBLE.test(path.relative(root, file));

export const isTestDouble = isTestDoubleUnder(REPO);

export const folderOf = (file: string) => {
  const relative = path.relative(SERVER_SOURCE, file);
  const [first, ...rest] = relative.split(path.sep);

  return rest.length === 0 ? relative : (first ?? relative);
};

export interface FolderEdge {
  readonly from: string;
  readonly to: string;
  readonly file: string;
  readonly target: string;
}

export const folderEdges = (
  files: ReadonlyArray<string>
): ReadonlyArray<FolderEdge> =>
  files.flatMap((file) =>
    valueImports(file).flatMap((target) => {
      const from = folderOf(file);
      const to = folderOf(target);

      return target.startsWith(SERVER_SOURCE) && from !== to
        ? [
            {
              from,
              to,
              file: path.relative(SERVER_SOURCE, file),
              target: path.relative(SERVER_SOURCE, target),
            },
          ]
        : [];
    })
  );

export const cycles = (
  edges: ReadonlyArray<FolderEdge>
): ReadonlyArray<ReadonlyArray<string>> => {
  const next = new Map<string, Set<string>>();

  for (const edge of edges) {
    const targets = next.get(edge.from) ?? new Set<string>();

    targets.add(edge.to);
    next.set(edge.from, targets);
  }

  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: Array<string> = [];
  const onStack = new Set<string>();
  const found: Array<ReadonlyArray<string>> = [];

  const visit = (node: string) => {
    index.set(node, index.size);
    low.set(node, index.size - 1);
    stack.push(node);
    onStack.add(node);

    for (const target of next.get(node) ?? []) {
      if (!index.has(target)) {
        visit(target);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(target) ?? 0));
      } else if (onStack.has(target)) {
        low.set(node, Math.min(low.get(node) ?? 0, index.get(target) ?? 0));
      }
    }

    if (low.get(node) === index.get(node)) {
      const component: Array<string> = [];

      for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
        onStack.delete(top);
        component.push(top);

        if (top === node) {
          break;
        }
      }

      if (component.length > 1) {
        found.push(component.toSorted());
      }
    }
  };

  for (const node of next.keys()) {
    if (!index.has(node)) {
      visit(node);
    }
  }

  return found;
};
