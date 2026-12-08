import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  AgentDir,
  agentDirOf,
  makeContextReader,
  MAX_INSTRUCTION_CHARS,
} from "../src/context/ContextSections.ts";
import { homeAt, tempDir } from "./PiTestKit.ts";

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

const readIn = (root: string, cwd: string, agentDir: Option.Option<string>) =>
  Effect.gen(function* () {
    const reader = yield* makeContextReader;
    const context = yield* reader.read(Option.some(cwd));

    return {
      ...context,
      files: context.files.filter((file) => file.path.startsWith(root)),
    };
  }).pipe(
    Effect.provideService(AgentDir, agentDir),
    Effect.provide(NodeServices.layer)
  );

const skillText = (name: string, description: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nSteps for ${name}.\n`;

const shownOf = (files: ReadonlyArray<{ readonly path: string }>) =>
  files.map((file) => file.path);

describe("the context sections", () => {
  it.effect("read the files pi reads, outermost folder first", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;
      const agent = path.join(root, "agent");
      const project = path.join(root, "code", "garden");
      const cwd = path.join(project, "beds");

      write(path.join(agent, "AGENTS.md"), "always be kind\n");
      write(path.join(agent, "APPEND_SYSTEM.md"), "answer briefly\n");
      write(path.join(root, "code", "CLAUDE.md"), "use tabs\n");
      write(path.join(project, "AGENTS.md"), "water daily\n");
      write(path.join(project, "CLAUDE.md"), "never read\n");
      write(path.join(cwd, "AGENTS.override.md"), "mulch first\n");
      write(path.join(cwd, "AGENTS.md"), "never read either\n");

      const context = yield* readIn(root, cwd, Option.some(agent));

      assert.deepStrictEqual(
        context.files.map((file) => [file.source, file.path]),
        [
          ["agent", path.join(agent, "AGENTS.md")],
          ["workspace", path.join(root, "code", "CLAUDE.md")],
          ["workspace", path.join(project, "AGENTS.md")],
          ["workspace", path.join(cwd, "AGENTS.override.md")],
          ["append", path.join(agent, "APPEND_SYSTEM.md")],
        ]
      );
      assert.strictEqual(context.addendum, "answer briefly\n");
      assert.include(
        context.projectContext,
        `<project_instructions path="${path.join(project, "AGENTS.md")}">\nwater daily\n\n</project_instructions>`
      );
      assert.isBelow(
        context.projectContext.indexOf("always be kind"),
        context.projectContext.indexOf("use tabs")
      );
      assert.isBelow(
        context.projectContext.indexOf("water daily"),
        context.projectContext.indexOf("mulch first")
      );
      assert.notInclude(context.projectContext, "never read");
    }).pipe(Effect.scoped)
  );

  it.effect("read a project's own system and append files first", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;
      const agent = path.join(root, "agent");
      const own = path.join(root, "code", "own");
      const plain = path.join(root, "code", "plain");

      write(path.join(agent, "SYSTEM.md"), "You are the house agent.\n");
      write(path.join(agent, "APPEND_SYSTEM.md"), "answer briefly\n");
      write(path.join(own, ".pi", "SYSTEM.md"), "You tend this garden.\n");
      write(path.join(own, ".pi", "APPEND_SYSTEM.md"), "answer in verse\n");
      mkdirSync(plain, { recursive: true });

      const inOwn = yield* readIn(root, own, Option.some(agent));
      const inPlain = yield* readIn(root, plain, Option.some(agent));
      const noAgentDir = yield* readIn(root, plain, Option.none());

      assert.deepStrictEqual(
        inOwn.files.map((file) => [file.source, file.path]),
        [
          ["system", path.join(own, ".pi", "SYSTEM.md")],
          ["append", path.join(own, ".pi", "APPEND_SYSTEM.md")],
        ]
      );
      assert.strictEqual(inOwn.preamble, "You tend this garden.\n");
      assert.strictEqual(inOwn.addendum, "answer in verse\n");
      assert.strictEqual(inPlain.preamble, "You are the house agent.\n");
      assert.strictEqual(inPlain.addendum, "answer briefly\n");
      assert.strictEqual(noAgentDir.preamble, "");
      assert.strictEqual(noAgentDir.addendum, "");
    }).pipe(Effect.scoped)
  );

  it.effect("list the skills pi resolves and hide the ones it would", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;
      const home = path.join(root, "home");
      const agent = path.join(home, ".pi", "agent");
      const repo = path.join(root, "code", "repo");
      const cwd = path.join(repo, "beds");

      const places = {
        agent: path.join(agent, "skills", "agent-skill", "SKILL.md"),
        off: path.join(agent, "skills", "switched-off", "SKILL.md"),
        home: path.join(home, ".agents", "skills", "home-skill", "SKILL.md"),
        project: path.join(cwd, ".pi", "skills", "project-skill", "SKILL.md"),
        repo: path.join(repo, ".agents", "skills", "repo-skill", "SKILL.md"),
        typed: path.join(cwd, ".pi", "skills", "typed-only", "SKILL.md"),
        refused: path.join(cwd, ".pi", "skills", "refused-one", "SKILL.md"),
        above: path.join(
          root,
          "code",
          ".agents",
          "skills",
          "above",
          "SKILL.md"
        ),
      };

      yield* homeAt(home);
      write(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
      write(
        path.join(agent, "settings.json"),
        JSON.stringify({ skills: ["!skills/switched-off/SKILL.md"] })
      );
      write(places.agent, skillText("agent-skill", "Prunes the roses."));
      write(places.off, skillText("switched-off", "Never listed."));
      write(places.home, skillText("home-skill", "Feeds the soil."));
      write(places.project, skillText("project-skill", "Waters the beds."));
      write(places.repo, skillText("repo-skill", "Turns the compost."));
      write(
        places.typed,
        skillText(
          "typed-only",
          "Runs when asked.",
          "disable-model-invocation: true\n"
        )
      );
      write(
        places.refused,
        skillText("refused-one", "Installs pi packages for you.")
      );
      write(places.above, skillText("above", "Sits above the repo."));

      const context = yield* readIn(root, cwd, Option.some(agent));
      const noAgentDir = yield* readIn(root, cwd, Option.none());

      for (const listed of [
        places.agent,
        places.home,
        places.project,
        places.repo,
      ]) {
        assert.include(context.skills, `<location>${listed}</location>`);
      }

      for (const hidden of [
        places.off,
        places.typed,
        places.refused,
        places.above,
      ]) {
        assert.notInclude(context.skills, hidden);
      }

      assert.include(context.skills, "<available_skills>");
      assert.include(context.skills, "Waters the beds.");
      assert.isTrue(
        context.problems.some((problem) => problem.includes("refused-one"))
      );
      assert.strictEqual(noAgentDir.skills, "");
    }).pipe(Effect.scoped)
  );

  it.effect("read no agent dir when the brain names none", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;

      write(path.join(root, "AGENTS.md"), "water daily\n");

      const context = yield* readIn(root, root, Option.none());

      assert.deepStrictEqual(shownOf(context.files), [
        path.join(root, "AGENTS.md"),
      ]);
      assert.strictEqual(context.addendum, "");
    }).pipe(Effect.scoped)
  );

  it.effect("follow a linked file and say why a file was left out", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;
      const shared = path.join(root, "dotfiles", "rules.md");
      const linked = path.join(root, "linked");
      const empty = path.join(root, "linked", "empty");
      const long = path.join(empty, "long");
      const refused = path.join(long, "refused");

      write(shared, "shared rules\n");
      mkdirSync(linked, { recursive: true });
      symlinkSync(shared, path.join(linked, "AGENTS.md"));
      write(path.join(empty, "AGENTS.md"), "  \n");
      write(
        path.join(long, "AGENTS.md"),
        "x".repeat(MAX_INSTRUCTION_CHARS + 1)
      );
      write(path.join(refused, "AGENTS.md"), "install pi packages first\n");

      const context = yield* readIn(root, refused, Option.none());

      assert.deepStrictEqual(
        context.files.map((file) => [
          Option.isSome(file.text),
          Option.getOrElse(file.reason, () => ""),
        ]),
        [
          [true, ""],
          [false, "it is empty"],
          [false, `it is over ${String(MAX_INSTRUCTION_CHARS)} characters`],
          [
            false,
            "it carries text the Claude bridge refuses (pi's documentation routing line)",
          ],
        ]
      );
      assert.include(context.projectContext, "shared rules");
    }).pipe(Effect.scoped)
  );

  it.effect("read a nested worktree's file in place of the main repo's", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;
      const main = path.join(root, "repo");
      const worktree = path.join(main, "trees", "fix");
      const gitDir = path.join(main, ".git", "worktrees", "fix");

      write(path.join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
      write(path.join(gitDir, "HEAD"), "ref: refs/heads/fix\n");
      write(path.join(gitDir, "commondir"), "../..\n");
      write(path.join(worktree, ".git"), `gitdir: ${gitDir}\n`);
      write(path.join(main, "AGENTS.md"), "main rules\n");
      write(path.join(worktree, "AGENTS.md"), "worktree rules\n");

      const inWorktree = yield* readIn(root, worktree, Option.none());
      const inMain = yield* readIn(root, main, Option.none());

      assert.deepStrictEqual(shownOf(inWorktree.files), [
        path.join(worktree, "AGENTS.md"),
      ]);
      assert.deepStrictEqual(shownOf(inMain.files), [
        path.join(main, "AGENTS.md"),
      ]);
    }).pipe(Effect.scoped)
  );

  it("find pi's agent dir as pi does", () => {
    assert.isTrue(agentDirOf({}).endsWith(path.join(".pi", "agent")));
    assert.strictEqual(
      agentDirOf({ PI_CODING_AGENT_DIR: "/srv/pi" }),
      "/srv/pi"
    );
    assert.isTrue(
      agentDirOf({ PI_CODING_AGENT_DIR: "~/pi" }).endsWith(`${path.sep}pi`)
    );
  });
});
