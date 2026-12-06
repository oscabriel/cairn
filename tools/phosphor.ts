import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");

export const OUTPUT = "apps/web/src/ui/Phosphor.ts";

export interface IconSource {
  readonly view: string;
  readonly name: string;
  readonly phosphor: string;
  readonly mirror?: true;
}

export const ICONS: ReadonlyArray<IconSource> = [
  { view: "ArrowDown", name: "arrow-down", phosphor: "arrow-down" },
  { view: "ArrowUp", name: "arrow-up", phosphor: "arrow-up" },
  { view: "Bot", name: "bot", phosphor: "robot" },
  { view: "Brain", name: "brain", phosphor: "brain" },
  { view: "Check", name: "check", phosphor: "check" },
  { view: "ChevronDown", name: "chevron-down", phosphor: "caret-down" },
  { view: "ChevronRight", name: "chevron-right", phosphor: "caret-right" },
  { view: "Circle", name: "circle", phosphor: "circle" },
  { view: "CircleAlert", name: "circle-alert", phosphor: "warning-circle" },
  { view: "CircleCheck", name: "circle-check", phosphor: "check-circle" },
  { view: "CircleDashed", name: "circle-dashed", phosphor: "circle-dashed" },
  { view: "CircleDot", name: "circle-dot", phosphor: "record" },
  { view: "CircleX", name: "circle-x", phosphor: "x-circle" },
  { view: "Copy", name: "copy", phosphor: "copy" },
  {
    view: "CornerDownLeft",
    name: "corner-down-left",
    phosphor: "arrow-elbow-down-left",
  },
  {
    view: "CornerLeftUp",
    name: "corner-left-up",
    phosphor: "arrow-bend-left-up",
  },
  {
    view: "CornerUpLeft",
    name: "corner-up-left",
    phosphor: "arrow-bend-up-left",
  },
  {
    view: "CornerUpRight",
    name: "corner-up-right",
    phosphor: "arrow-bend-up-right",
  },
  { view: "Ellipsis", name: "ellipsis", phosphor: "dots-three" },
  { view: "Eye", name: "eye", phosphor: "eye" },
  { view: "File", name: "file", phosphor: "file" },
  { view: "FileDiff", name: "file-diff", phosphor: "git-diff" },
  { view: "FileIcon", name: "file", phosphor: "file" },
  { view: "FilePen", name: "file-pen", phosphor: "note-pencil" },
  { view: "Folder", name: "folder", phosphor: "folder" },
  { view: "FolderOpen", name: "folder-open", phosphor: "folder-open" },
  { view: "FolderPlus", name: "folder-plus", phosphor: "folder-plus" },
  { view: "Gauge", name: "gauge", phosphor: "gauge" },
  { view: "GitBranch", name: "git-branch", phosphor: "git-branch" },
  { view: "Globe", name: "globe", phosphor: "globe" },
  { view: "Image", name: "image", phosphor: "image" },
  { view: "Info", name: "info", phosphor: "info" },
  { view: "ListPlus", name: "list-plus", phosphor: "list-plus" },
  { view: "ListTree", name: "list-tree", phosphor: "tree-view" },
  { view: "LoaderCircle", name: "loader-circle", phosphor: "circle-notch" },
  { view: "Lock", name: "lock", phosphor: "lock" },
  { view: "LockOpen", name: "lock-open", phosphor: "lock-open" },
  { view: "Menu", name: "menu", phosphor: "list" },
  {
    view: "MessageSquareDashed",
    name: "message-square-dashed",
    phosphor: "selection",
  },
  { view: "Minimize2", name: "minimize-2", phosphor: "arrows-in-simple" },
  {
    view: "PanelRight",
    name: "panel-right",
    phosphor: "sidebar-simple",
    mirror: true,
  },
  { view: "Paperclip", name: "paperclip", phosphor: "paperclip" },
  { view: "PenLine", name: "pen-line", phosphor: "pencil-simple-line" },
  { view: "Pencil", name: "pencil", phosphor: "pencil-simple" },
  { view: "Plus", name: "plus", phosphor: "plus" },
  { view: "RefreshCw", name: "refresh-cw", phosphor: "arrows-clockwise" },
  {
    view: "RotateCcw",
    name: "rotate-ccw",
    phosphor: "arrow-counter-clockwise",
  },
  { view: "RotateCw", name: "rotate-cw", phosphor: "arrow-clockwise" },
  { view: "Search", name: "search", phosphor: "magnifying-glass" },
  { view: "Settings", name: "settings", phosphor: "gear" },
  { view: "Sparkles", name: "sparkles", phosphor: "sparkle" },
  { view: "Square", name: "square", phosphor: "square" },
  { view: "SquareCheck", name: "square-check", phosphor: "check-square" },
  {
    view: "SquareTerminal",
    name: "square-terminal",
    phosphor: "terminal-window",
  },
  { view: "Star", name: "star", phosphor: "star" },
  { view: "Target", name: "target", phosphor: "target" },
  { view: "Trash2", name: "trash-2", phosphor: "trash" },
  { view: "TriangleAlert", name: "triangle-alert", phosphor: "warning" },
  { view: "Wrench", name: "wrench", phosphor: "wrench" },
  { view: "X", name: "x", phosphor: "x" },
];

const LINE_WIDTH = 80;

const MIRROR = "matrix(-1 0 0 1 256 0)";

const SVG =
  /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 256 256" fill="currentColor"><path d="(?<d>[^"]+)"\/><\/svg>\s*$/u;

const packageRoot = (): string =>
  path.join(root, "apps/web/node_modules/@phosphor-icons/core");

const pathOf = (folder: string, phosphor: string): string => {
  const file = path.join(folder, "assets/regular", `${phosphor}.svg`);
  const d = SVG.exec(readFileSync(file, "utf-8"))?.groups?.d;

  if (d === undefined) {
    throw new Error(`${file} is not one path on a 256 unit square`);
  }

  return d;
};

export const generate = (): string => {
  const folder = packageRoot();

  const icons = ICONS.map(({ view, phosphor, mirror }) => {
    const d = pathOf(folder, phosphor);

    const attributes =
      mirror === true
        ? `{ d: ${view}_PATH, transform: "${MIRROR}" }`
        : `{ d: ${view}_PATH }`;

    const oneLine = `export const ${view}: IconNode = [["path", ${attributes}]];`;

    const declaration =
      oneLine.length > LINE_WIDTH
        ? `export const ${view}: IconNode = [\n  ["path", ${attributes}],\n];`
        : oneLine;

    return [`const ${view}_PATH =\n  "${d}";`, "", declaration].join("\n");
  });

  return [
    'import type { IconNode } from "../composer/Icon.ts";',
    "",
    icons.join("\n\n"),
    "",
  ].join("\n");
};

if (import.meta.main) {
  const target = path.join(root, OUTPUT);
  const text = generate();

  if (process.argv.includes("--check")) {
    const current = readFileSync(target, "utf-8");

    if (current !== text) {
      process.stderr.write(`${OUTPUT} is stale: run node tools/phosphor.ts\n`);
      process.exit(1);
    }
  } else {
    writeFileSync(target, text);
    process.stdout.write(`${OUTPUT}: ${ICONS.length} icons\n`);
  }
}
