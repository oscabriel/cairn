import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { generate, ICONS, OUTPUT } from "./phosphor.ts";

const root = path.join(import.meta.dirname, "..");

describe("tools/phosphor.ts", () => {
  it("would write the icon module that is checked in", () => {
    expect(readFileSync(path.join(root, OUTPUT), "utf-8")).toBe(generate());
  });

  it("names each view's icon once", () => {
    const views = ICONS.map((icon) => icon.view);

    expect(new Set(views).size).toBe(views.length);
  });
});
