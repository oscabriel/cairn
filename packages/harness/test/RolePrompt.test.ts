import { BrainId } from "@cairn/domain/Ids";
import {
  ASK_PARENT_TOOL,
  DELEGATING_TOOLS,
  REPORT_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_TOOLS,
} from "@cairn/domain/SubagentTools";
import { ThreadRole, Title } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import { refusedPhrases } from "../src/context/PromptSafety.ts";
import {
  rolePromptOf,
  rolePromptText,
  UNNAMED_PROJECT,
} from "../src/context/RolePrompt.ts";

const PEER = BrainId.make("brain_peer_7");

const GARDEN = Title.make("Garden");

const textOf = (
  role: ThreadRole,
  origin: Option.Option<BrainId> = Option.none(),
  projectTitle: Option.Option<Title> = Option.none()
) => rolePromptText(role, origin, projectTitle);

const named = (tool: string) => `\`${tool}\``;

describe("the role prompt", () => {
  it("names the project thread's project, or says this project", () => {
    const titled = textOf("project", Option.none(), Option.some(GARDEN));
    const untitled = textOf("project");

    assert.isTrue(
      titled.startsWith(
        "You are the project thread for Garden. You run in Cairn,"
      )
    );
    assert.isTrue(
      untitled.startsWith(
        `You are the project thread for ${UNNAMED_PROJECT}. You run in Cairn,`
      )
    );
    assert.notInclude(untitled, "Garden");
  });

  it("gives a project thread every delegating tool and none of a child's", () => {
    const text = textOf("project", Option.none(), Option.some(GARDEN));

    for (const tool of DELEGATING_TOOLS) {
      assert.include(text, named(tool));
    }

    assert.notInclude(text, named(ASK_PARENT_TOOL));
    assert.notInclude(text, named(REPORT_TOOL));
    assert.include(text, "## You coordinate; subagents do the work");
  });

  it("tells a scratch thread it may spawn and that it works on its own", () => {
    const text = textOf("scratch", Option.none(), Option.some(GARDEN));

    assert.isTrue(text.startsWith("You are a scratch thread in Cairn"));
    assert.include(text, named(SUBAGENT_SPAWN_TOOL));
    assert.notInclude(text, "Garden");
    assert.notInclude(text, named(REPORT_TOOL));
  });

  it("tells a subagent and a workflow node to ask and report, not spawn", () => {
    for (const role of ["subagent", "workflow_node"] as const) {
      const text = textOf(role);

      assert.include(text, named(ASK_PARENT_TOOL));
      assert.include(text, named(REPORT_TOOL));
      assert.include(text, "cannot start subagents");
      assert.notInclude(text, named(SUBAGENT_SPAWN_TOOL));
      assert.notInclude(text, "linked peer Cairn brain");
    }

    assert.isTrue(textOf("subagent").startsWith("You are a subagent in Cairn"));
    assert.isTrue(
      textOf("workflow_node").startsWith("You are a workflow node in Cairn")
    );
  });

  it("names the peer brain a delegated thread came from", () => {
    for (const role of ["subagent", "workflow_node"] as const) {
      const local = textOf(role);
      const delegated = textOf(role, Option.some(PEER));

      assert.isTrue(delegated.startsWith(local));
      assert.include(
        delegated,
        "delegated from a linked peer Cairn brain (brain_peer_7)"
      );
    }

    for (const role of ["project", "scratch", "judge"] as const) {
      assert.strictEqual(textOf(role, Option.some(PEER)), textOf(role));
    }
  });

  it("tells a judge to give its verdict without any subagent tool", () => {
    const text = textOf("judge");

    assert.isTrue(text.startsWith("You are a judge in Cairn"));
    assert.include(text, "verdict");

    for (const tool of SUBAGENT_TOOLS) {
      assert.notInclude(text, named(tool));
    }
  });

  it("renders the same text for the same thread every time", () => {
    for (const role of ThreadRole.literals) {
      const binding = {
        role: Option.some(role),
        origin: Option.some(PEER),
        projectTitle: Option.some(GARDEN),
      };

      assert.deepStrictEqual(rolePromptOf(binding), rolePromptOf(binding));
      assert.strictEqual(
        textOf(role, Option.some(PEER), Option.some(GARDEN)),
        textOf(role, Option.some(PEER), Option.some(GARDEN))
      );
    }
  });

  it("renders nothing for a thread with no role yet", () => {
    assert.isTrue(
      Option.isNone(
        rolePromptOf({
          role: Option.none(),
          origin: Option.some(PEER),
          projectTitle: Option.some(GARDEN),
        })
      )
    );
  });

  it("carries no text the Claude bridge refuses to send", () => {
    for (const role of ThreadRole.literals) {
      assert.deepStrictEqual(
        refusedPhrases(textOf(role, Option.some(PEER), Option.some(GARDEN))),
        []
      );
      assert.deepStrictEqual(refusedPhrases(textOf(role)), []);
    }
  });
});
