import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export default function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), "cairn-vt-"));

  process.env.TMPDIR = root;

  return () => {
    rmSync(root, { recursive: true, force: true });
  };
}
