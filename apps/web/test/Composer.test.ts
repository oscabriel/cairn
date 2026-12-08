import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";

import { scratchShortcutHint } from "../src/features/shell/ShellFrame.ts";
import {
  ComposerEvents,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { MintId } from "../src/queries/ClientCommands.ts";
import { BRAIN_A, RECEIPT, THREAD } from "./Fixtures.ts";

const PROJECT = ProjectId.make("project-garden");

const LAUNCHED = ThreadId.make("thread-first");

const FIRST_MESSAGE = "Plan the raised beds";

const message = HtmlLocator.role("textbox", { name: "Message" });

const send = HtmlLocator.role("button", { name: "Send" });

const composerProps = (target: ComposerTarget) =>
  ({
    brainId: BRAIN_A,
    target,
    sendShortcut: "enter",
    modelLabel: "Default model",
    workspaceLabel: "Project checkout",
    placeholder: "Describe the work",
  }) as const;

const caughtUp = new BrainRequestFailed({
  operation: "submitTurn",
  reason: "refused",
  status: Option.some(409),
  code: Option.some("thread_not_open"),
  detail: Option.some("This thread has not started yet."),
});

describe("the composer", () => {
  it.effect(
    "keeps a hero's first message through a failed submit and sends it once on retry",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
        );

        s.type(message, FIRST_MESSAGE)
          .click(send)
          .expectExact(MintId)
          .keepPending(MintId)
          .click(send)
          .expectIgnored()
          .fire(message, "keydown", {
            key: "Enter",
            shift: false,
            ctrl: false,
            meta: false,
            composing: false,
          });

        assert.deepStrictEqual(
          s.pending.map((pending) => pending.command.args),
          [{ prefix: "msg" }]
        );

        s.resolve(MintId, "msg-first")
          .expectExact(MintId)
          .resolve(MintId, LAUNCHED)
          .emitted(ComposerEvents.Launching({ threadId: LAUNCHED }))
          .expectExact(CairnUi.LaunchProjectThread)
          .resolve(CairnUi.LaunchProjectThread, RECEIPT)
          .expectExact(SubmitTurn);

        const firstAttempt = s.pending[0]?.command.args;

        s.fail(SubmitTurn, caughtUp)
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "The brain refused the request (refused: thread_not_open). This thread has not started yet."
          )
          .expect(message)
          .toHaveValue(FIRST_MESSAGE)
          .click(send)
          .expectExact(SubmitTurn);

        const retried = s.pending[0]?.command.args;

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-first"),
        })
          .emitted(ComposerEvents.Sent({ threadId: LAUNCHED, launched: true }))
          .expect(message)
          .toHaveValue("");

        assert.deepStrictEqual(
          [firstAttempt, retried],
          [
            {
              brainId: BRAIN_A,
              threadId: LAUNCHED,
              text: FIRST_MESSAGE,
              requestId: "msg-first",
            },
            {
              brainId: BRAIN_A,
              threadId: LAUNCHED,
              text: FIRST_MESSAGE,
              requestId: "msg-first",
            },
          ]
        );
      })
  );

  it.effect("gives each composer its own shortcut hint", () =>
    Effect.gen(function* () {
      const thread = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(
          ComposerTarget.Thread({
            threadId: THREAD,
            permissions: { mode: "auto", allow: [] },
            modeCeiling: "full-access",
            working: false,
            stopRequested: false,
          })
        )
      );
      const hero = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
      );

      thread
        .expect(message)
        .toHaveAttribute("aria-describedby", `composer-hint-${THREAD}`);
      hero
        .expect(message)
        .toHaveAttribute("aria-describedby", `composer-hint-hero-${PROJECT}`);
    })
  );

  it("names the scratch shortcut for the platform", () => {
    assert.deepStrictEqual(
      [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        "Mozilla/5.0 (X11; Linux x86_64)",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      ].map(scratchShortcutHint),
      ["Cmd+J", "Cmd+J", "Ctrl+J", "Ctrl+J"]
    );
  });
});
