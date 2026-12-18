import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_PERMISSIONS } from "@cairn/domain/Types";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { AgentDir } from "../src/context/ContextSections.ts";
import {
  bindingOf,
  migrateThreadDoc,
  THREAD_DOC_VERSION,
} from "../src/pi/ThreadDoc.ts";
import {
  homeAt,
  newFaux,
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const SKILLS = [
  ["prune-roses", "Prunes the roses.", "Cut above a bud."],
  ["water-beds", "Waters the beds.", "Soak the roots."],
] as const;

const agentWithSkills = Effect.gen(function* () {
  const agentDir = mkdtempSync(path.join(tmpdir(), "cairn-agent-dir-"));

  yield* homeAt(agentDir);

  for (const [name, description, body] of SKILLS) {
    mkdirSync(path.join(agentDir, "skills", name), { recursive: true });
    writeFileSync(
      path.join(agentDir, "skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`
    );
  }

  return agentDir;
});

const latestSkillsSection = (context: Context): string => {
  let latest = "";

  for (const message of context.messages) {
    if (
      message.role === "system" &&
      message.sections !== undefined &&
      "skills" in message.sections
    ) {
      latest = message.sections.skills ?? "";
    }
  }

  return latest;
};

const skillsOff = (...disabledSkills: ReadonlyArray<string>) => ({
  disabledSkills,
});

describe("tool switches", () => {
  it.effect(
    "leave a switched off skill out of the skills section from the thread's next run",
    () =>
      Effect.gen(function* () {
        const faux = newFaux();
        const agentDir = yield* agentWithSkills;
        const threadId = thread("thr_switch_section");
        const sent: Array<string> = [];
        const capture =
          (reply: string) =>
          (context: Context): AssistantMessage => {
            sent.push(latestSkillsSection(context));

            return textTurn(reply);
          };

        yield* Effect.gen(function* () {
          const kit = yield* startKit({ faux });
          const { pi } = yield* kit.current;

          yield* pi.createConversation(
            specOf(threadId, kit.dir, DEFAULT_PERMISSIONS, "scratch")
          );
          faux.setResponses([capture("one"), capture("two")]);
          yield* runTurn(pi, threadId, "req_1", "hello");
          yield* pi.setToolSwitches({
            threadId,
            toolSwitches: skillsOff("prune-roses"),
          });
          yield* runTurn(pi, threadId, "req_2", "again");
        }).pipe(Effect.provideService(AgentDir, Option.some(agentDir)));

        const [before = "", after = ""] = sent;

        assert.include(before, "<name>prune-roses</name>");
        assert.include(before, "<name>water-beds</name>");
        assert.notInclude(after, "<name>prune-roses</name>");
        assert.include(after, "<name>water-beds</name>");
      }).pipe(Effect.scoped),
    testLimit(60_000)
  );

  it.effect(
    "do not expand a switched off skill's command, nor offer it, while still listing it",
    () =>
      Effect.gen(function* () {
        const faux = newFaux();
        const agentDir = yield* agentWithSkills;
        const threadId = thread("thr_switch_command");
        const sent: Array<string> = [];

        const outcome = yield* Effect.gen(function* () {
          const kit = yield* startKit({ faux });
          const { pi } = yield* kit.current;

          yield* pi.createConversation(specOf(threadId, kit.dir));
          yield* pi.setToolSwitches({
            threadId,
            toolSwitches: skillsOff("prune-roses"),
          });
          faux.setResponses([
            (context) => {
              sent.push(
                JSON.stringify(
                  context.messages.findLast(
                    (message) => message.role === "user"
                  )?.content
                )
              );

              return textTurn("done");
            },
          ]);
          yield* runTurn(
            pi,
            threadId,
            "req_1",
            "/skill:prune-roses then /skill:water-beds"
          );

          return {
            commands: yield* pi.listCommands(threadId),
            skills: yield* pi.skillsOf(threadId),
          };
        }).pipe(Effect.provideService(AgentDir, Option.some(agentDir)));

        const [typed = ""] = sent;

        assert.notInclude(typed, "Cut above a bud.");
        assert.include(typed, "Soak the roots.");
        assert.deepStrictEqual(
          outcome.commands
            .filter((command) => command.kind === "skill")
            .map((command) => command.name),
          ["water-beds"]
        );
        assert.deepStrictEqual(outcome.skills, [
          { name: "prune-roses", description: "Prunes the roses." },
          { name: "water-beds", description: "Waters the beds." },
        ]);
      }).pipe(Effect.scoped),
    testLimit(60_000)
  );

  it("read a conversation kept before them with every skill on", () => {
    const kept = {
      threadId: "thr_kept",
      permissions: { mode: "full-access", allow: [] },
      role: "project",
      origin: null,
      projectTitle: null,
      interaction: "default",
    };

    assert.deepStrictEqual(
      [
        bindingOf(migrateThreadDoc(kept, 3)).disabledSkills,
        bindingOf(
          migrateThreadDoc(
            { ...kept, disabledSkills: ["prune-roses"] },
            THREAD_DOC_VERSION
          )
        ).disabledSkills,
        bindingOf(
          migrateThreadDoc(
            { ...kept, disabledSkills: "prune-roses" },
            THREAD_DOC_VERSION
          )
        ).disabledSkills,
      ],
      [[], ["prune-roses"], []]
    );
  });
});
