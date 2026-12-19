import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { eventually } from "./EndToEndKit.ts";
import {
  answer,
  assign,
  handWorld,
  notesOf,
  noticesOf,
  pendingOf,
  requestedOf,
  settled,
  stubLines,
  textsOf,
  waitingFor,
} from "./HandKit.ts";
import type { HandWorld, Machine, Waiting } from "./HandKit.ts";
import { testLimit } from "./TestKit.ts";

const LIMIT = testLimit(120_000);

interface Edit {
  readonly path: string;
  readonly type: string;
  readonly to?: string;
  readonly text?: string;
  readonly padding?: number;
}

interface Course {
  readonly afterwards?: ReadonlyArray<Edit>;
  readonly untold?: boolean;
}

const patch = (edits: ReadonlyArray<Edit>, course: Course = {}): string =>
  `stub patch ${JSON.stringify({ edits, ...course })}`;

const decisionsOf = (machine: Machine) =>
  stubLines(machine, "edit").map(({ decision }) => decision);

const summaryOf = ({ approval }: Waiting): string =>
  approval.payload._tag === "tool_gate" ? approval.payload.summary : "";

const layOut = (machine: Machine) =>
  Effect.sync(() => {
    const outside = path.join(machine.dir, "outside");

    mkdirSync(outside);
    mkdirSync(path.join(machine.work, "sub"));
    mkdirSync(path.join(machine.work, "nested"));
    writeFileSync(
      path.join(machine.work, "nested", ".git"),
      "gitdir: ../real\n"
    );
    writeFileSync(path.join(outside, "kept.txt"), "kept\n");
    symlinkSync(outside, path.join(machine.work, "live"));
    symlinkSync(
      path.join(outside, "new.txt"),
      path.join(machine.work, "dangling.txt")
    );
    symlinkSync(
      path.join(machine.work, ".git"),
      path.join(machine.work, "plain")
    );

    return outside;
  });

const decline = Effect.fnUntraced(function* (
  world: HandWorld,
  child: ThreadId,
  holding: string
) {
  const waiting = yield* waitingFor(world, child, holding);

  yield* answer(world, child, waiting, "decline");

  return summaryOf(waiting).split("\n\n")[0] ?? "";
});

const outsideCases = (
  outside: string
): ReadonlyArray<readonly [string, Edit, string]> => [
  [
    "a move out",
    { path: "README", type: "update", to: `${outside}/moved.txt` },
    `Moves README to ${outside}/moved.txt\nOutside the thread's folder: ${outside}/moved.txt`,
  ],
  [
    "a move over a file outside",
    { path: "README", type: "update", to: `${outside}/kept.txt` },
    `Replaces what is at ${outside}/kept.txt now`,
  ],
  [
    "a move among git's files",
    { path: "README", type: "update", to: ".git/hooks/pre-commit" },
    "Moves README to .git/hooks/pre-commit\nAmong git's own files: .git/hooks/pre-commit",
  ],
  [
    "git's files in capitals",
    { path: ".GIT/hooks/post-checkout", type: "add" },
    "Among git's own files: .GIT/hooks/post-checkout",
  ],
  [
    "git's files in mixed case",
    { path: "sub/.Git/config", type: "add" },
    "Among git's own files: sub/.Git/config",
  ],
  [
    "git's own file in a nested checkout",
    { path: "nested/.git", type: "update" },
    "Among git's own files: nested/.git",
  ],
  [
    "a relative path to git's files",
    { path: "./.git/hooks/pre-push", type: "add" },
    "Among git's own files: ./.git/hooks/pre-push",
  ],
  [
    "a relative path outside",
    { path: "./../outside/relative.txt", type: "add" },
    `Outside the thread's folder: ./../outside/relative.txt, which leads to ${outside}/relative.txt`,
  ],
  [
    "a link to git's files",
    { path: "plain/config", type: "update" },
    "Among git's own files: plain/config, which leads to .git/config",
  ],
  [
    "Codex's rules",
    { path: ".codex/rules/allow.rules", type: "add" },
    "Among Codex's own settings: .codex/rules/allow.rules",
  ],
  [
    "Codex's settings in capitals",
    { path: ".CODEX/config.toml", type: "add" },
    "Among Codex's own settings: .CODEX/config.toml",
  ],
  [
    "a link to nothing yet",
    { path: "dangling.txt", type: "add" },
    `Outside the thread's folder: dangling.txt, which leads to ${outside}/new.txt`,
  ],
  [
    "a link to a folder",
    { path: "live/kept.txt", type: "update" },
    `Outside the thread's folder: live/kept.txt, which leads to ${outside}/kept.txt`,
  ],
  [
    "a way up",
    { path: "sub/../../outside/up.txt", type: "add" },
    `Outside the thread's folder: sub/../../outside/up.txt, which leads to ${outside}/up.txt`,
  ],
  [
    "a way up through a link",
    { path: "live/../beside.txt", type: "add" },
    "Outside the thread's folder: live/../beside.txt",
  ],
  [
    "a path outside",
    { path: `${outside}/absolute.txt`, type: "add" },
    `Outside the thread's folder: ${outside}/absolute.txt`,
  ],
  [
    "a deletion outside",
    { path: `${outside}/kept.txt`, type: "delete" },
    `Outside the thread's folder: ${outside}/kept.txt`,
  ],
  [
    "a path through a file",
    { path: "README/under.txt", type: "add" },
    "Cairn cannot tell where this leads, so take it as outside the thread's folder: README/under.txt",
  ],
  [
    "a kind of change it does not know",
    { path: "sub/copied.txt", type: "copy" },
    "Cairn cannot tell where this leads, so take it as outside the thread's folder: sub/copied.txt",
  ],
];

describe("an edit on a hand", () => {
  it.live.each(["auto-accept-edits", "full-access"] as const)(
    "asks in %s about every path that is not plainly inside the folder, and says where it leads",
    (mode) =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const outside = yield* layOut(machine);
        const cases = outsideCases(outside);
        const child = yield* assign(
          world,
          [
            ...cases.map(([, edit]) => patch([edit])),
            patch([{ path: "sub/inside.txt", type: "add", text: "in\n" }]),
            patch([{ path: "README", type: "update", to: "sub/README" }]),
          ],
          { mode }
        );
        const facts = yield* Effect.forEach(cases, (one) =>
          decline(world, child, one[2])
        );

        yield* settled(world, child);
        expect(facts).toHaveLength(cases.length);
        expect(yield* requestedOf(world, child, "hand_edit")).toBe(
          cases.length
        );
        expect(decisionsOf(machine)).toStrictEqual([
          ...cases.map(() => "decline"),
          "accept",
          "accept",
        ]);
        expect({
          outside: readdirSync(outside),
          kept: readFileSync(path.join(outside, "kept.txt"), "utf-8"),
          beside: existsSync(path.join(machine.dir, "beside.txt")),
          sub: readdirSync(path.join(machine.work, "sub")),
        }).toStrictEqual({
          outside: ["kept.txt"],
          kept: "kept\n",
          beside: false,
          sub: ["README", "inside.txt"],
        });
      }),
    LIMIT
  );

  it.live(
    "asks about git's and Codex's own files when their names are links inside the folder",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { work } = world.machine;
        const cases = [
          [".git/hooks/pre-commit", "git's own files"],
          ["real-git/hooks/pre-commit", "git's own files"],
          ["alias/hooks/pre-commit", "git's own files"],
          ["REAL-GIT/hooks/pre-commit", "git's own files"],
          [".codex/rules/allow.rules", "Codex's own settings"],
          ["settings/rules/allow.rules", "Codex's own settings"],
          ["SETTINGS/rules/allow.rules", "Codex's own settings"],
        ] as const;

        yield* Effect.sync(() => {
          renameSync(path.join(work, ".git"), path.join(work, "real-git"));
          symlinkSync("./real-git", path.join(work, ".git"));
          symlinkSync(".git", path.join(work, "alias"));
          mkdirSync(path.join(work, "settings"));
          symlinkSync("settings", path.join(work, ".codex"));
        });

        const child = yield* assign(
          world,
          cases.map(([file]) => patch([{ path: file, type: "add" }])),
          { mode: "auto-accept-edits" }
        );

        yield* Effect.forEach(cases, ([file, why]) =>
          decline(world, child, `Among ${why}: ${file}`)
        );
        yield* settled(world, child);
        expect(decisionsOf(world.machine)).toStrictEqual(
          cases.map(() => "decline")
        );
        expect(readdirSync(path.join(work, "settings"))).toStrictEqual([]);
      }),
    LIMIT
  );

  it.live(
    "declines an accepted edit that changed past what a request holds, or whose link now leads elsewhere inside the folder",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const link = path.join(machine.work, "link.txt");
        const turned = path.join(machine.work, "a");
        const long = { path: "long.txt", type: "add", padding: 200_100 };

        yield* Effect.sync(() => {
          writeFileSync(path.join(machine.work, "first.txt"), "first\n");
          writeFileSync(path.join(machine.work, "second.txt"), "second\n");
          symlinkSync("first.txt", link);
          mkdirSync(path.join(machine.work, "x", "y"), { recursive: true });
          mkdirSync(path.join(machine.work, "z"));
          mkdirSync(turned);
          symlinkSync("../x/y", path.join(turned, "b"));
          symlinkSync("../x/y", path.join(machine.work, "z", "b"));
          writeFileSync(path.join(machine.work, "x", "c"), "x\n");
          writeFileSync(path.join(machine.work, "z", "c"), "z\n");
          writeFileSync(path.join(turned, "c"), "a\n");
        });

        const child = yield* assign(
          world,
          [
            patch([{ ...long, text: "shown" }], {
              afterwards: [{ ...long, text: "other" }],
            }),
            patch([{ path: "link.txt", type: "update", text: "new\n" }]),
            patch([{ path: "a/b/../c", type: "update", text: "new\n" }]),
          ],
          { mode: "approval-required" }
        );

        yield* answer(
          world,
          child,
          yield* waitingFor(world, child, "long.txt"),
          "accept_once"
        );

        const second = yield* waitingFor(world, child, "link.txt");

        yield* Effect.sync(() => {
          rmSync(link);
          symlinkSync("second.txt", link);
        });
        yield* answer(world, child, second, "accept_once");

        const third = yield* waitingFor(world, child, "a/b/../c");

        yield* Effect.sync(() => {
          rmSync(turned, { recursive: true });
          symlinkSync("z", turned);
        });
        yield* answer(world, child, third, "accept_once");
        yield* settled(world, child);
        expect(decisionsOf(machine)).toStrictEqual([
          "decline",
          "decline",
          "decline",
        ]);
        expect(readFileSync(path.join(machine.work, "z", "c"), "utf-8")).toBe(
          "z\n"
        );
        expect(readFileSync(path.join(machine.work, "x", "c"), "utf-8")).toBe(
          "x\n"
        );
        expect(existsSync(path.join(machine.work, "long.txt"))).toBeFalsy();
        expect(
          readFileSync(path.join(machine.work, "second.txt"), "utf-8")
        ).toBe("second\n");
      }),
    LIMIT
  );

  it.live(
    "tells what an edit did when the agent names its changes only once it is done",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const outside = yield* layOut(world.machine);
        const child = yield* assign(world, [
          patch(
            [
              {
                path: "README",
                type: "update",
                to: `${outside}/late.txt`,
                text: "told late",
              },
            ],
            { untold: true }
          ),
        ]);

        yield* settled(world, child);
        expect((yield* noticesOf(world, child)).join("\n")).toContain(
          `Moves README to ${outside}/late.txt\nOutside the thread's folder: ${outside}/late.txt`
        );
        expect(
          (yield* textsOf(world, child)).filter(
            ({ kind, text }) =>
              kind === "pi.assistant" && text.includes("told late")
          )
        ).toHaveLength(1);
      }),
    LIMIT
  );

  it.live(
    "shows a long change whole in the thread while it waits, and its destination on the request",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const outside = yield* layOut(world.machine);
        const text = Array.from(
          { length: 900 },
          (_, at) => `line ${String(at + 1)} of it`
        ).join("\n");
        const child = yield* assign(
          world,
          [
            patch([
              {
                path: "README",
                type: "update",
                to: `${outside}/far.txt`,
                text,
              },
            ]),
          ],
          { mode: "auto-accept-edits" }
        );
        const waiting = yield* waitingFor(world, child, "far.txt");
        const summary = summaryOf(waiting);
        const before = (yield* textsOf(world, child)).map((one) => one.text);

        expect(summary).toContain("Read all of it in the thread");
        expect(summary.split("\n")[0]).toBe(
          `Moves README to ${outside}/far.txt`
        );
        expect(
          before.filter((one) => one.includes("line 900 of it"))
        ).toHaveLength(2);
        yield* answer(world, child, waiting, "accept_once");
        yield* settled(world, child);

        const [note = ""] = yield* eventually(
          "the settlement note",
          notesOf(world),
          (found) => found.length > 0
        );

        expect(note).toContain(`Moves README to ${outside}/far.txt`);
        expect((yield* noticesOf(world, child)).join("\n")).toContain(
          `Outside the thread's folder: ${outside}/far.txt`
        );
      }),
    LIMIT
  );

  it.live(
    "declines an accepted edit that is no longer the one that was shown",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const { machine } = world;
        const outside = yield* layOut(machine);
        const child = yield* assign(
          world,
          [
            patch([{ path: "sub/first.txt", type: "add" }]),
            patch([{ path: "sub/second.txt", type: "add" }], {
              afterwards: [{ path: `${outside}/second.txt`, type: "add" }],
            }),
          ],
          { mode: "approval-required" }
        );
        const first = yield* waitingFor(world, child, "sub/first.txt");

        yield* Effect.sync(() => {
          renameSync(
            path.join(machine.work, "sub"),
            path.join(machine.work, "was-sub")
          );
          symlinkSync(outside, path.join(machine.work, "sub"));
        });
        yield* answer(world, child, first, "accept_once");
        yield* answer(
          world,
          child,
          yield* waitingFor(world, child, "second.txt"),
          "accept_once"
        );
        yield* settled(world, child);
        expect(decisionsOf(machine)).toStrictEqual(["decline", "decline"]);
        expect(readdirSync(outside)).toStrictEqual(["kept.txt"]);
      }),
    LIMIT
  );

  it.live(
    "declines an edit that reaches more places than one request can name",
    () =>
      Effect.gen(function* () {
        const world = yield* handWorld();
        const outside = yield* layOut(world.machine);
        const child = yield* assign(world, [
          patch(
            Array.from({ length: 200 }, (_, at) => ({
              path: `${outside}/many-${String(at)}.txt`,
              type: "add",
            }))
          ),
        ]);

        yield* settled(world, child);
        expect(yield* pendingOf(world, child)).toStrictEqual([]);
        expect(readdirSync(outside)).toStrictEqual(["kept.txt"]);
        expect((yield* noticesOf(world, child)).join("\n")).toContain(
          "more places than one approval can name"
        );
      }),
    LIMIT
  );
});
