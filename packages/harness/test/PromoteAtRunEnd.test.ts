import type { ThreadId } from "@cairn/domain/Ids";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import type {
  EntryId,
  EntryRecord,
  SubmissionId,
} from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Equivalence, Option, Predicate } from "effect";

import { durable } from "../src/pi/Durable.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { request, specOf, startKit, textTurn, thread } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const PROMOTE_LIMIT = testLimit(30_000);

const SPARE_TURNS = 6;

const textOf = (message: Message): string => {
  if (message.role === "system") {
    return "";
  }

  if (Predicate.isString(message.content)) {
    return message.content;
  }

  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
};

interface HeldTurn {
  readonly started: Effect.Effect<void>;
  readonly release: Effect.Effect<void>;
}

interface ScriptedModel {
  readonly requests: Array<ReadonlyArray<Message>>;
  readonly turns: ReadonlyArray<HeldTurn>;
  readonly steps: Array<FauxResponseStep>;
}

const scriptedModel = (
  held: ReadonlyArray<AssistantMessage>
): ScriptedModel => {
  const requests: Array<ReadonlyArray<Message>> = [];
  const gates = held.map(() => ({
    started: Promise.withResolvers<undefined>(),
    release: Promise.withResolvers<undefined>(),
  }));
  const heldStep =
    (answer: AssistantMessage, at: number): FauxResponseStep =>
    async (context) => {
      const gate = gates[at];

      requests.push([...context.messages]);
      gate?.started.resolve(undefined);
      await gate?.release.promise;

      return answer;
    };
  const spare: FauxResponseStep = (context) => {
    requests.push([...context.messages]);

    return textTurn("spare");
  };

  return {
    requests,
    turns: gates.map((gate) => ({
      started: Effect.promise(async () => {
        await gate.started.promise;
      }),
      release: Effect.sync(() => {
        gate.release.resolve(undefined);
      }),
    })),
    steps: [
      ...held.map((answer, at) => heldStep(answer, at)),
      ...Array.from({ length: SPARE_TURNS }, () => spare),
    ],
  };
};

const turnOf = (model: ScriptedModel, at: number): HeldTurn =>
  Option.getOrThrow(Option.fromUndefinedOr(model.turns[at]));

const send = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  requestId: string,
  text: string
) =>
  Effect.map(
    pi.submitTurn({
      threadId,
      requestId: request(requestId),
      kind: "follow_up",
      inputKind: "user",
      text: Option.some(text),
      attachments: [],
    }),
    (submitted) => Option.getOrThrow(submitted.submissionId)
  );

const inputTexts = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "cairn.user" || entry.kind === "pi.user"
      ? [(entry.model ?? []).map(textOf).join("\n")]
      : []
  );

const sawText = (model: ScriptedModel, at: number, text: string): boolean =>
  (model.requests[at] ?? []).some((message) => textOf(message) === text);

const recordOf = (pi: PiHarness["Service"], id: SubmissionId) =>
  durable("submission-status", async (context) => {
    const submission = await pi.harness.submission(id, context);

    return Option.fromUndefinedOr(await submission?.status(context));
  });

const statusOf = (pi: PiHarness["Service"], id: SubmissionId) =>
  Effect.map(
    recordOf(pi, id),
    Option.map((record) => record.status)
  );

const answerOf = (pi: PiHarness["Service"], id: SubmissionId) =>
  Effect.map(
    recordOf(pi, id),
    Option.flatMap((record) => Option.fromUndefinedOr(record.answer))
  );

const sameAnswer = Option.makeEquivalence(Equivalence.strictEqual<EntryId>());

const answeredTogether = (
  pi: PiHarness["Service"],
  first: SubmissionId,
  second: SubmissionId
) =>
  Effect.map(
    Effect.all([answerOf(pi, first), answerOf(pi, second)]),
    ([one, other]) => Option.isSome(one) && sameAnswer(one, other)
  );

describe("a follow-up promoted to a steer at the end of a run", () => {
  it.effect(
    "is placed when the run's last response ends, read by the run that follows, and nothing queued is lost",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_promote_in_flight");
        const model = scriptedModel([textTurn("Last answer of the run.")]);
        const last = turnOf(model, 0);

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_pif_first", "first");
        yield* last.started;

        const waiting = yield* send(
          pi,
          threadId,
          "req_pif_a",
          "waits its turn"
        );
        const promotedId = yield* send(
          pi,
          threadId,
          "req_pif_b",
          "steer me in"
        );
        const promoted = yield* pi.promoteQueued(threadId, promotedId);
        const modes = (yield* pi.listQueued(threadId)).map((row) => row.mode);

        yield* last.release;
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            promoted,
            modes,
            nextRunSawSteer: sawText(model, 1, "steer me in"),
            nextRunSawFollowUp: sawText(model, 1, "waits its turn"),
            inputs: inputTexts(yield* pi.readEntries(threadId)),
            settled: [
              yield* statusOf(pi, waiting),
              yield* statusOf(pi, promotedId),
            ],
            answeredTogether: yield* answeredTogether(pi, waiting, promotedId),
            left: yield* pi.listQueued(threadId),
          },
          {
            promoted: "promoted",
            modes: ["followUp", "steer"],
            nextRunSawSteer: true,
            nextRunSawFollowUp: true,
            inputs: ["first", "waits its turn", "steer me in"],
            settled: [Option.some("done"), Option.some("done")],
            answeredTogether: true,
            left: [],
          }
        );
      }).pipe(Effect.scoped),
    PROMOTE_LIMIT
  );

  it.effect(
    "promoted while the run that answers the follow-up before it is on its last response is placed when that run ends, read by the run after it, and nothing queued is lost",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_promote_after_end");
        const model = scriptedModel([
          textTurn("Last answer of the first run."),
          textTurn("Answer to the follow-up."),
        ]);
        const ending = turnOf(model, 0);
        const following = turnOf(model, 1);

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_pae_first", "first");
        yield* ending.started;

        const waiting = yield* send(
          pi,
          threadId,
          "req_pae_a",
          "waits its turn"
        );
        const promotedId = yield* send(
          pi,
          threadId,
          "req_pae_b",
          "steer me in"
        );

        yield* ending.release;
        yield* following.started;

        const promoted = yield* pi.promoteQueued(threadId, promotedId);
        const modes = (yield* pi.listQueued(threadId)).map((row) => row.mode);

        yield* following.release;
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            promoted,
            modes,
            followingRunSawSteer: sawText(model, 1, "steer me in"),
            steerRead: sawText(model, 2, "steer me in"),
            inputs: inputTexts(yield* pi.readEntries(threadId)),
            settled: [
              yield* statusOf(pi, waiting),
              yield* statusOf(pi, promotedId),
            ],
            answeredTogether: yield* answeredTogether(pi, waiting, promotedId),
            left: yield* pi.listQueued(threadId),
          },
          {
            promoted: "promoted",
            modes: ["steer"],
            followingRunSawSteer: false,
            steerRead: true,
            inputs: ["first", "waits its turn", "steer me in"],
            settled: [Option.some("done"), Option.some("done")],
            answeredTogether: false,
            left: [],
          }
        );
      }).pipe(Effect.scoped),
    PROMOTE_LIMIT
  );
});
