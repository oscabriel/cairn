import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { SERVER_ROOT, SOURCE_ROOT } from "./TestKit.ts";

const IMPORT_PATTERN =
  /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^"';]*?\s+from\s+)?["'](?<specifier>[^"']+)["']/gu;

const sourceFiles = readdirSync(SOURCE_ROOT, {
  withFileTypes: true,
  recursive: true,
}).flatMap((entry) =>
  entry.isFile() && entry.name.endsWith(".ts")
    ? [path.join(entry.parentPath, entry.name)]
    : []
);

const localEdgesOf = (file: string): ReadonlyArray<string> =>
  Array.from(
    readFileSync(file, "utf-8").matchAll(IMPORT_PATTERN),
    (match) => match.groups?.specifier ?? ""
  )
    .filter((specifier) => specifier.startsWith("."))
    .map((specifier) => path.resolve(path.dirname(file), specifier));

const cyclesIn = (
  graph: ReadonlyMap<string, ReadonlyArray<string>>
): ReadonlyArray<ReadonlyArray<string>> => {
  const done = new Set<string>();
  const cycles: Array<ReadonlyArray<string>> = [];

  const visit = (node: string, trail: ReadonlyArray<string>) => {
    const seen = trail.indexOf(node);

    if (seen !== -1) {
      cycles.push([...trail.slice(seen), node]);

      return;
    }

    if (done.has(node)) {
      return;
    }

    for (const next of graph.get(node) ?? []) {
      visit(next, [...trail, node]);
    }

    done.add(node);
  };

  for (const node of graph.keys()) {
    visit(node, []);
  }

  return cycles;
};

describe("the server's import graph", () => {
  it("has no import cycles", () => {
    const graph = new Map(
      sourceFiles.map((file) => [file, localEdgesOf(file)])
    );

    expect(
      cyclesIn(graph).map((cycle) =>
        cycle.map((file) => path.relative(SERVER_ROOT, file)).join(" -> ")
      )
    ).toStrictEqual([]);
  });
});
