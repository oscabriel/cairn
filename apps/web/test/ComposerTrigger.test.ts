import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import {
  appliedPick,
  pathMenuOf,
} from "../src/features/thread/ComposerMenu.ts";
import {
  composerTriggerOf,
  fileMentionOf,
} from "../src/features/thread/ComposerTrigger.ts";
import type { ComposerTrigger } from "../src/features/thread/ComposerTrigger.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";

const triggerOf = (text: string, caret = text.length) =>
  Option.match(composerTriggerOf(text, caret), {
    onNone: () => "closed",
    onSome: ({ kind, query, start }) => `${kind}@${String(start)}:${query}`,
  });

const PATH_TRIGGER: ComposerTrigger = {
  kind: "paths",
  start: 5,
  end: 9,
  query: "bed",
};

describe("a composer trigger", () => {
  it("opens for each of the four menus at a word boundary", () => {
    assert.deepStrictEqual(
      [
        triggerOf("/Wat"),
        triggerOf("tidy /skill:Pr"),
        triggerOf("tidy $Pr"),
        triggerOf("$"),
        triggerOf("read @src/Bed"),
        triggerOf("@"),
        triggerOf("line one\n@notes"),
      ],
      [
        "commands@0:wat",
        "skills@5:pr",
        "mentions@5:pr",
        "mentions@0:",
        "paths@5:src/Bed",
        "paths@0:",
        "paths@9:notes",
      ]
    );
  });

  it("stays closed for paths, mid-word sigils, money, code and math", () => {
    assert.deepStrictEqual(
      [
        triggerOf("/tmp/build.sh"),
        triggerOf("/tmp/build.sh", 2),
        triggerOf("mail me@home"),
        triggerOf("a$water"),
        triggerOf("it costs $100"),
        triggerOf("about $5k"),
        triggerOf("or $1e6"),
        triggerOf("or $3.50"),
        triggerOf("run `echo $wat"),
        triggerOf("run `echo $wat` now", "run `echo $wat".length),
        triggerOf("```\n$wat"),
        triggerOf("```\n@src"),
        triggerOf("where $x + $wa$", "where $x + $wa".length),
        triggerOf("plain words"),
        triggerOf("trailing "),
      ],
      [
        "closed",
        "closed",
        "closed",
        "closed",
        "closed",
        "closed",
        "closed",
        "closed",
        "mentions@10:wat",
        "closed",
        "closed",
        "closed",
        "closed",
        "closed",
        "closed",
      ]
    );
  });
});

describe("a file mention", () => {
  it("links the basename to the path the way the transcript reads it", () => {
    assert.deepStrictEqual(
      [
        fileMentionOf({ path: "src/garden.ts", kind: "file" }),
        fileMentionOf({ path: "docs/raised beds.md", kind: "file" }),
        fileMentionOf({ path: "notes/[draft] (v2)#1?.md", kind: "file" }),
        fileMentionOf({ path: "back\\slash.md", kind: "file" }),
        fileMentionOf({ path: "apps", kind: "directory" }),
        fileMentionOf({ path: ".gitignore", kind: "file" }),
        fileMentionOf({ path: "docs/café.md", kind: "file" }),
      ],
      [
        "[garden.ts](src/garden.ts)",
        "[raised beds.md](docs/raised%20beds.md)",
        "[\\[draft\\] (v2)#1?.md](./notes/%5Bdraft%5D%20%28v2%29%231%3F.md)",
        "[back\\\\slash.md](./back%5Cslash.md)",
        "[apps](apps/)",
        "[.gitignore](./.gitignore)",
        "[café.md](./docs/caf%C3%A9.md)",
      ]
    );
  });

  it("is never taken from a search for an older query", () => {
    const text = "read @bed";
    const stale = AsyncResult.success(
      {
        query: "be",
        entries: [{ path: "beans.md", kind: "file" as const }],
        truncated: false,
      },
      { waiting: true }
    );
    const current = AsyncResult.success({
      query: "bed",
      entries: [{ path: "beds/north.md", kind: "file" as const }],
      truncated: false,
    });

    assert.deepStrictEqual(
      [
        appliedPick(text, pathMenuOf(PATH_TRIGGER, stale), 0),
        appliedPick(text, pathMenuOf(PATH_TRIGGER, current), 0),
      ],
      [
        Option.none(),
        Option.some({
          text: "read [north.md](beds/north.md) ",
          caret: "read [north.md](beds/north.md) ".length,
        }),
      ]
    );
  });

  it("says why a thread's folder cannot be searched once a file has taken its place", () => {
    const refused = AsyncResult.fail(
      new BrainRequestFailed({
        operation: "searchPaths",
        reason: "refused",
        status: Option.some(409),
        code: Option.some("not_a_directory"),
        detail: Option.none(),
      })
    );

    assert.deepInclude(pathMenuOf(PATH_TRIGGER, refused), {
      notice: Option.some("This thread's folder is now a file."),
    });
  });
});
