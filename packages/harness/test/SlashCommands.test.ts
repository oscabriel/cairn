import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { AgentDir } from "../src/context/ContextSections.ts";
import {
  expandTemplate,
  parseCommandArgs,
  SlashCommands,
  substituteArgs,
} from "../src/context/SlashCommands.ts";
import { homeAt, tempDir } from "./PiTestKit.ts";

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

const expandIn = (
  agentDir: Option.Option<string>,
  cwd: string,
  texts: ReadonlyArray<string>
) =>
  Effect.gen(function* () {
    const slash = yield* SlashCommands;

    return {
      texts: yield* Effect.forEach(texts, (text) =>
        slash.expand(Option.some(cwd), text, [])
      ),
      commands: yield* slash.list(Option.some(cwd)),
    };
  }).pipe(
    Effect.provide(SlashCommands.layerNoDeps),
    Effect.provideService(AgentDir, agentDir),
    Effect.provide(NodeServices.layer)
  );

describe("slash commands", () => {
  it("split arguments the way pi does", () => {
    assert.deepStrictEqual(parseCommandArgs(`one "two words" 'three more'`), [
      "one",
      "two words",
      "three more",
    ]);
    assert.deepStrictEqual(parseCommandArgs(`don't "" say \\"hi`), [
      "don't",
      "",
      "say",
      '\\"hi',
    ]);
    assert.deepStrictEqual(parseCommandArgs(`"say \\"hi\\"" 'open quote`), [
      'say "hi"',
      "'open",
      "quote",
    ]);
    assert.deepStrictEqual(parseCommandArgs("   "), []);
  });

  it("fill a template's placeholders the way pi does", () => {
    const args = ["alpha", "beta", "gamma"];

    assert.strictEqual(
      substituteArgs("$1 then $3, all: $@ / $ARGUMENTS, none: [$9]", args),
      "alpha then gamma, all: alpha beta gamma / alpha beta gamma, none: []"
    );
    assert.strictEqual(
      substituteArgs(
        `\${2:-two} \${5:-five} \${@:-all} \${@:2} \${@:2:1}`,
        args
      ),
      "beta five alpha beta gamma beta gamma beta"
    );
    assert.strictEqual(
      substituteArgs(`\${ARGUMENTS:-nothing given} \${@:0}`, []),
      "nothing given "
    );
    assert.strictEqual(substituteArgs("costs $5", ["$1"]), "costs ");
    assert.strictEqual(substituteArgs("say $1", ["$2", "no"]), "say $2");
  });

  it("expand only a command that names a template", () => {
    const templates = [
      {
        name: "review",
        description: "Reviews something",
        argumentHint: Option.none<string>(),
        content: "Review $1.\n",
        filePath: "/p/review.md",
      },
    ];

    assert.strictEqual(
      expandTemplate("/review the\nlast commit", templates),
      "Review the.\n"
    );
    assert.strictEqual(expandTemplate("/review", templates), "Review .\n");
    assert.strictEqual(
      expandTemplate("/reviews now", templates),
      "/reviews now"
    );
    assert.strictEqual(
      expandTemplate(" /review now", templates),
      " /review now"
    );
  });

  it.effect(
    "expand a skill command and a prompt template from pi's files",
    () =>
      Effect.gen(function* () {
        const root = yield* tempDir;
        const home = path.join(root, "home");
        const agent = path.join(home, ".pi", "agent");
        const cwd = path.join(root, "code", "garden");
        const skillDir = path.join(agent, "skills", "prune-roses");
        const typedDir = path.join(cwd, ".pi", "skills", "typed-only");

        yield* homeAt(home);
        write(
          path.join(skillDir, "SKILL.md"),
          "---\nname: prune-roses\ndescription: Prunes the roses.\n---\n\nCut above a bud.\n"
        );
        write(
          path.join(typedDir, "SKILL.md"),
          "---\nname: typed-only\ndescription: Runs when asked.\ndisable-model-invocation: true\n---\n\nOnly when typed.\n"
        );
        write(
          path.join(agent, "prompts", "plant.md"),
          `---\ndescription: Plants something\n---\nPlant $1 in the \${2:-back} bed.\n`
        );
        write(path.join(agent, "prompts", "water.md"), "Water everything.\n");
        write(path.join(cwd, ".pi", "prompts", "water.md"), "Water only $@.\n");
        write(path.join(agent, "prompts", "notes.txt"), "Never a command.\n");

        const found = yield* expandIn(Option.some(agent), cwd, [
          "/skill:prune-roses the old ones first",
          "/skill:prune-roses",
          "/skill:typed-only",
          "/skill:missing now",
          '/plant "sweet peas"',
          "/water the beds",
          "/notes",
          "tell me about /plant",
          "first use /skill:prune-roses, then /skill:typed-only and /skill:missing",
          "/water near the/skill:prune-roses path and /skill:prune-roses",
        ]);

        const [
          skill,
          bare,
          typed,
          unknown,
          plant,
          water,
          notes,
          plain,
          referenced,
          templated,
        ] = found.texts;

        const mentions = yield* expandIn(Option.some(agent), cwd, [
          "please $prune-roses the old ones",
          "keep $PATH and $prune-roses-later as they are",
          "it costs $100, or $5k with $1e6 spare",
          "math $prune-roses$ and `$prune-roses` stay",
          "```\n$prune-roses\n```",
          "$typed-only then /skill:prune-roses and $prune-roses",
          "/skill:prune-roses then $prune-roses",
        ]);

        const noAgentDir = yield* expandIn(Option.none(), cwd, [
          "/skill:prune-roses",
        ]);

        const block = `<skill name="prune-roses" location="${path.join(skillDir, "SKILL.md")}">\nReferences are relative to ${skillDir}.\n\nCut above a bud.\n</skill>`;
        const typedBlock = `<skill name="typed-only" location="${path.join(typedDir, "SKILL.md")}">\nReferences are relative to ${typedDir}.\n\nOnly when typed.\n</skill>`;

        assert.strictEqual(skill, `${block}\n\nthe old ones first`);
        assert.strictEqual(bare, block);
        assert.strictEqual(typed, typedBlock);
        assert.strictEqual(unknown, "/skill:missing now");
        assert.strictEqual(plant, "Plant sweet peas in the back bed.");
        assert.strictEqual(water, "Water only the beds.\n");
        assert.strictEqual(notes, "/notes");
        assert.strictEqual(plain, "tell me about /plant");
        assert.strictEqual(
          referenced,
          `${block}\n\n${typedBlock}\n\nfirst use /skill:prune-roses, then /skill:typed-only and /skill:missing`
        );
        assert.strictEqual(
          templated,
          `${block}\n\nWater only near the/skill:prune-roses path and /skill:prune-roses.\n`
        );
        assert.deepStrictEqual(mentions.texts, [
          `${block}\n\nplease $prune-roses the old ones`,
          "keep $PATH and $prune-roses-later as they are",
          "it costs $100, or $5k with $1e6 spare",
          "math $prune-roses$ and `$prune-roses` stay",
          "```\n$prune-roses\n```",
          `${typedBlock}\n\n${block}\n\n$typed-only then /skill:prune-roses and $prune-roses`,
          `${block}\n\nthen $prune-roses`,
        ]);
        assert.deepStrictEqual(noAgentDir.texts, ["/skill:prune-roses"]);
        assert.deepStrictEqual(noAgentDir.commands, []);
        assert.deepStrictEqual(
          found.commands.map((command) => [
            command.kind,
            command.name,
            command.description,
          ]),
          [
            ["template", "plant", "Plants something"],
            ["template", "water", "Water only $@."],
            ["skill", "prune-roses", "Prunes the roses."],
            ["skill", "typed-only", "Runs when asked."],
          ]
        );
      }).pipe(Effect.scoped)
  );
});
