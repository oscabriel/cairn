import { ApprovalId } from "@cairn/domain/Ids";
import type { ApprovalPayload } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Queue, Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import {
  answeredSearchText,
  answeredSummaryOf,
} from "../src/features/thread/AnsweredRequest.ts";
import {
  ApprovalCardEvents,
  ApprovalCardMessage,
  ApprovalCardNoDeps,
  SECRET_HINT,
} from "../src/features/thread/ApprovalCard.ts";
import { deriveTimelineRows } from "../src/features/thread/TranscriptModel.ts";
import { BrainHttp, BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { ProvideSecret } from "../src/queries/SecretCommands.ts";
import { NO_LIVE_TEXT } from "../src/queries/TranscriptState.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, jsonRoute, serverOf, urlOf } from "./FakeBrain.ts";
import { approvalLine, approvalOf, RECEIPT, THREAD } from "./Fixtures.ts";

const VALUE = "sk-live-cardSecretValue42";

const LABEL = "Stripe test key";

const secret: ApprovalPayload = {
  _tag: "secret_request",
  label: LABEL,
  reason: "To create the test customer.",
};

const pending = approvalLine("tool.t7", approvalOf(secret));

const props = {
  threadId: pending.approval.threadId,
  approvalId: pending.approvalId,
  approval: pending.approval,
};

const field = HtmlLocator.label(LABEL);

const button = (name: string) => HtmlLocator.role("button", { name });

const holdsValue = (tree: unknown): boolean =>
  JSON.stringify(tree, (_key, value: unknown) =>
    Redacted.isRedacted(value) ? "<redacted>" : value
  ).includes(VALUE);

describe("a secret request card", () => {
  it.effect(
    "takes the value in a password field and keeps nothing of it once it is sent",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

        card
          .expect(
            HtmlLocator.role("heading", { name: "A secret for the agent" })
          )
          .toExist()
          .expect(field)
          .toHaveAttribute("type", "password")
          .expect(Locator.text(SECRET_HINT))
          .toExist()
          .expect(button("Give secret"))
          .toHaveAttribute("aria-disabled", "true")
          .type(field, VALUE)
          .expect(button("Give secret"))
          .toHaveAttribute("aria-disabled", false)
          .click(button("Give secret"))
          .expectExact(ProvideSecret);

        const sent: unknown = card.pending[0]?.command.args;

        assert.deepStrictEqual(
          Predicate.hasProperty(sent, "value") &&
            Redacted.isRedacted(sent.value)
            ? Option.some(Redacted.value(sent.value))
            : Option.none(),
          Option.some(VALUE)
        );
        card.expect(field).toHaveValue("");
        assert.isFalse(holdsValue(card.root));

        card
          .resolve(ProvideSecret, { provided: true })
          .emitted(
            ApprovalCardEvents.Answered({ approvalId: pending.approvalId })
          );
      })
  );

  it.effect("clears the value from its Model the moment it is sent", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(ApprovalCardNoDeps, props);

      story.send(
        ApprovalCardMessage.UpdatedSecret({ value: Redacted.make(VALUE) })
      );

      const typed = Redacted.value(story.model.secret);

      story
        .send(ApprovalCardMessage.ClickedProvideSecret())
        .expectExact(ProvideSecret);

      assert.strictEqual(typed, VALUE);
      assert.strictEqual(Redacted.value(story.model.secret), "");
      assert.isFalse(holdsValue(story.model));
      story
        .resolve(ProvideSecret, { provided: true })
        .emitted(
          ApprovalCardEvents.Answered({ approvalId: pending.approvalId })
        );
    })
  );

  it.effect(
    "keeps the value cleared when the brain refuses it, so it is typed again",
    () =>
      Effect.gen(function* () {
        const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

        card
          .type(field, VALUE)
          .click(button("Give secret"))
          .expectExact(ProvideSecret)
          .fail(
            ProvideSecret,
            new BrainRequestFailed({
              operation: "provideSecret",
              reason: "refused",
              status: Option.some(409),
              code: Option.some("already_answered"),
              detail: Option.some("This secret request is no longer waiting."),
            })
          )
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "The brain refused the request (refused: already_answered). This secret request is no longer waiting."
          )
          .expect(field)
          .toHaveValue("");
      })
  );

  it.effect("is declined through the domain with no value at all", () =>
    Effect.gen(function* () {
      const card = yield* HtmlScene.make(ApprovalCardNoDeps, props);

      card
        .type(field, VALUE)
        .click(button("Decline"))
        .expectExact(CairnUi.AnswerApproval);

      assert.deepStrictEqual(card.pending[0]?.command.args, {
        input: {
          approvalId: pending.approvalId,
          answer: { _tag: "secret_request", decision: "declined" },
          decider: Option.none(),
        },
      });
      card.expect(field).toHaveValue("");
      card
        .resolve(CairnUi.AnswerApproval, RECEIPT)
        .emitted(
          ApprovalCardEvents.Answered({ approvalId: pending.approvalId })
        );
    })
  );

  it.effect(
    "leaves a transcript row that says only whether a secret was given",
    () =>
      Effect.gen(function* () {
        const given = approvalLine(
          "tool.t8",
          approvalOf(secret, {
            status: "answered",
            answer: Option.some({
              _tag: "secret_request",
              decision: "provided",
            }),
            decider: Option.some({ _tag: "User", deviceId: Option.none() }),
          })
        );
        const refused = approvalLine(
          "tool.t9",
          approvalOf(secret, {
            status: "answered",
            answer: Option.some({
              _tag: "secret_request",
              decision: "declined",
            }),
            decider: Option.some({ _tag: "User", deviceId: Option.none() }),
          })
        );
        const rows = deriveTimelineRows([], {
          phase: "idle",
          runStartedAtMs: Option.none(),
          live: NO_LIVE_TEXT,
          approvals: [given, refused],
          children: [],
          visibility: "showAll",
          expandedTurns: new Set(),
          expandedGroups: new Set(),
          expandAll: false,
          outbox: [],
        });

        assert.deepStrictEqual(
          [given, refused].map((line) => {
            const summary = answeredSummaryOf(line.approval);

            return {
              kind: summary.kind,
              subject: summary.subject,
              answer: summary.answer,
              note: summary.note,
              search: answeredSearchText(summary),
            };
          }),
          [
            {
              kind: "Secret",
              subject: LABEL,
              answer: "Secret provided",
              note: Option.none(),
              search: `Secret\n${LABEL}\nSecret provided\n`,
            },
            {
              kind: "Secret",
              subject: LABEL,
              answer: "Declined",
              note: Option.none(),
              search: `Secret\n${LABEL}\nDeclined\n`,
            },
          ]
        );
        assert.isFalse(holdsValue(rows));
      })
  );
});

describe("BrainHttp.provideSecret", () => {
  it.effect(
    "posts the value to the request's own path on the thread's brain, and only there",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const approvalId = ApprovalId.make("tool.t7");
        const path = `/api/threads/${THREAD}/secrets/${approvalId}`;

        attic.routes.push(
          jsonRoute(attic, "POST", path, () => ({ provided: true }))
        );

        const reply = yield* Effect.gen(function* () {
          const http = yield* BrainHttp;

          return yield* http.provideSecret(
            {
              baseUrl: urlOf("http://attic.example.test"),
              token: Option.some(Redacted.make("attic-token")),
            },
            THREAD,
            approvalId,
            Redacted.make(VALUE)
          );
        }).pipe(Effect.provide(fakeBrainsLayer([attic], seen, dials, false)));

        assert.deepStrictEqual(reply, { provided: true });
        assert.deepStrictEqual(
          seen.map((request) => ({
            method: request.method,
            path: request.path,
            body: request.body,
          })),
          [
            {
              method: "POST",
              path,
              body: Option.some(JSON.stringify({ value: VALUE })),
            },
          ]
        );
      })
  );
});
