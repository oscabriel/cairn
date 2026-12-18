import { ApprovalId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import type { ApprovalSignal, ConversationSpec } from "@cairn/domain/Ports";
import type { ThreadRole } from "@cairn/domain/Types";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Ref, Schema } from "effect";

import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  ApprovalRequester,
  ApprovalRequestFailed,
} from "../src/tools/ApprovalGate.ts";
import type { UserSecretRequest } from "../src/tools/ApprovalGate.ts";
import { hiddenToolsOf } from "../src/tools/RoleGate.ts";
import {
  SecretDeliveryFailed,
  SecretFilePath,
  SecretFiles,
} from "../src/tools/SecretFiles.ts";
import {
  REQUEST_SECRET_TOOL,
  SECRET_CANCELLED_TEXT,
  SECRET_DECLINED_TEXT,
  SECRET_EXPIRED_TEXT,
  SECRET_MISSING_TEXT,
  SECRET_PROVIDED_TEXT,
  secretDeliveryText,
  SecretRequestDetails,
  SecretTools,
  secretUnavailableText,
} from "../src/tools/SecretTools.ts";
import type { SecretOutcome } from "../src/tools/SecretTools.ts";
import {
  request,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";
import type { Kit } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const SECRET_LIMIT = testLimit(20_000);

const LABEL = "GitHub token";

const ROLES: ReadonlyArray<ThreadRole> = [
  "project",
  "scratch",
  "subagent",
  "workflow_node",
  "judge",
];

const JUDGE_REFUSAL = `<harness>
[error] Tool ${REQUEST_SECRET_TOOL} is not available
</harness>`;

const REASON = "To open the pull request.";

const APPROVAL = ApprovalId.make("tool.t1");

const FILE = SecretFilePath.make("/data/secrets/tool.t1");

type Delivery = Effect.Effect<
  Option.Option<SecretFilePath>,
  SecretDeliveryFailed
>;

type Ask = Effect.Effect<void, ApprovalRequestFailed>;

interface Rig {
  readonly kit: Kit;
  readonly asked: Queue.Queue<UserSecretRequest>;
  readonly deliveries: Ref.Ref<number>;
}

const decodeDetails = Schema.decodeUnknownOption(SecretRequestDetails);

const rigWith = Effect.fnUntraced(function* (
  delivery: Delivery = Effect.succeedSome(FILE),
  ask: Ask = Effect.void
) {
  const asked = yield* Queue.unbounded<UserSecretRequest>();
  const deliveries = yield* Ref.make(0);
  const files = Layer.succeed(
    SecretFiles,
    SecretFiles.of({
      deliver: () =>
        Effect.andThen(
          Ref.update(deliveries, (n) => n + 1),
          delivery
        ),
    })
  );
  const requester = Layer.succeed(
    ApprovalRequester,
    ApprovalRequester.of({
      request: () => Effect.void,
      askUser: () => Effect.void,
      askSecret: (secret) => Effect.andThen(Queue.offer(asked, secret), ask),
    })
  );
  const kit = yield* startKit({
    secretTools: SecretTools.layerNoDeps.pipe(
      Layer.provide(Layer.mergeAll(files, requester))
    ),
  });

  return { kit, asked, deliveries } satisfies Rig;
});

const roleSpec = (
  threadId: ThreadId,
  dir: string,
  role: ThreadRole
): ConversationSpec => ({ ...specOf(threadId, dir), role });

const start = Effect.fnUntraced(function* (
  rig: Rig,
  threadId: ThreadId,
  role: ThreadRole = "project"
) {
  const { pi } = yield* rig.kit.current;

  yield* pi.createConversation(roleSpec(threadId, rig.kit.dir, role));
  rig.kit.faux.setResponses([
    toolTurn([[REQUEST_SECRET_TOOL, { label: LABEL, reason: REASON }]]),
    textTurn("Going on."),
  ]);
  yield* pi.submitTurn({
    threadId,
    requestId: request(`req_${threadId}`),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some("Open the pull request."),
    attachments: [],
  });
});

interface Seen {
  readonly text: string;
  readonly isError: boolean;
  readonly outcome: Option.Option<SecretOutcome>;
}

const resultOf = (entries: ReadonlyArray<EntryRecord>): Option.Option<Seen> =>
  Option.fromUndefinedOr(
    entries
      .flatMap((entry) =>
        entry.kind === "pi.tool-result" ? (entry.model ?? []) : []
      )
      .flatMap((message): ReadonlyArray<Seen> =>
        message.role === "toolResult" &&
        message.toolName === REQUEST_SECRET_TOOL
          ? [
              {
                text: message.content
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("\n"),
                isError: message.isError,
                outcome: Option.map(
                  decodeDetails(message.details),
                  (details) => details.outcome
                ),
              },
            ]
          : []
      )[0]
  );

const sleepingTools = (pi: PiHarness["Service"]) =>
  Effect.map(
    pi.inspect,
    (inspection) =>
      inspection.tasks.filter(
        (task) =>
          task.record.kind === ToolTask.definition.name &&
          task.record.state.status === "sleeping"
      ).length
  );

const answered = (
  rig: Rig,
  threadId: ThreadId,
  signal: ApprovalSignal,
  reopen = false
) =>
  Effect.gen(function* () {
    const asked = yield* Queue.take(rig.asked);
    const before = yield* rig.kit.current;
    const parked = yield* sleepingTools(before.pi);
    const { pi } = reopen ? yield* rig.kit.crashAndReopen : before;
    const outcome = yield* pi.signalApproval({
      threadId,
      approvalId: asked.approvalId,
      key: request(`sig_${threadId}`),
      signal,
    });

    yield* pi.waitForIdle(threadId);

    return {
      asked,
      parked,
      outcome,
      result: resultOf(yield* pi.readEntries(threadId)),
      askedAgain: yield* Queue.size(rig.asked),
      deliveries: yield* Ref.get(rig.deliveries),
    };
  });

const secretAnswer = (decision: "provided" | "declined"): ApprovalSignal => ({
  _tag: "Answered",
  kind: "secret_request",
  answer: { _tag: "secret_request", decision },
});

const settledWith = (signal: ApprovalSignal, delivery?: Delivery) =>
  Effect.gen(function* () {
    const rig = yield* rigWith(delivery);
    const threadId = thread("thr_secret_settled");

    yield* start(rig, threadId);

    return yield* answered(rig, threadId, signal);
  });

describe("request_secret", () => {
  it.effect(
    "asks the user, parks, and returns only the file's path once the secret is given",
    () =>
      Effect.gen(function* () {
        const seen = yield* settledWith(secretAnswer("provided"));

        assert.deepStrictEqual(
          {
            asked: {
              threadId: seen.asked.threadId,
              label: seen.asked.label,
              reason: seen.asked.reason,
            },
            parked: seen.parked,
            outcome: seen.outcome,
            result: seen.result,
            askedAgain: seen.askedAgain,
            deliveries: seen.deliveries,
          },
          {
            asked: {
              threadId: thread("thr_secret_settled"),
              label: LABEL,
              reason: REASON,
            },
            parked: 1,
            outcome: "delivered",
            result: Option.some({
              text: SECRET_PROVIDED_TEXT(LABEL, FILE),
              isError: false,
              outcome: Option.some<SecretOutcome>("provided"),
            }),
            askedAgain: 0,
            deliveries: 1,
          }
        );
      }).pipe(Effect.scoped),
    SECRET_LIMIT
  );

  const settled = [
    ["declined", secretAnswer("declined"), SECRET_DECLINED_TEXT],
    ["expired", { _tag: "Expired" }, SECRET_EXPIRED_TEXT],
    [
      "cancelled",
      { _tag: "Cancelled", reason: "run_stopped" },
      SECRET_CANCELLED_TEXT,
    ],
  ] as const satisfies ReadonlyArray<
    readonly [SecretOutcome, ApprovalSignal, string]
  >;

  for (const [outcome, signal, text] of settled) {
    it.effect(
      `says the request was ${outcome} and writes no file`,
      () =>
        Effect.gen(function* () {
          const seen = yield* settledWith(signal);

          assert.deepStrictEqual(
            { result: seen.result, deliveries: seen.deliveries },
            {
              result: Option.some({
                text,
                isError: false,
                outcome: Option.some<SecretOutcome>(outcome),
              }),
              deliveries: 0,
            }
          );
        }).pipe(Effect.scoped),
      SECRET_LIMIT
    );
  }

  it.effect(
    "says the secret is gone when the brain no longer holds it",
    () =>
      Effect.gen(function* () {
        const seen = yield* settledWith(
          secretAnswer("provided"),
          Effect.succeedNone
        );

        assert.deepStrictEqual(
          seen.result,
          Option.some({
            text: SECRET_MISSING_TEXT,
            isError: false,
            outcome: Option.some<SecretOutcome>("missing"),
          })
        );
      }).pipe(Effect.scoped),
    SECRET_LIMIT
  );

  it.effect(
    "fails the call, naming no path, when the file cannot be written",
    () =>
      Effect.gen(function* () {
        const seen = yield* settledWith(
          secretAnswer("provided"),
          Effect.fail(
            new SecretDeliveryFailed({
              approvalId: APPROVAL,
              message: "write failed",
              retryable: true,
            })
          )
        );

        assert.deepStrictEqual(
          Option.map(seen.result, ({ text, isError }) => ({ text, isError })),
          Option.some({ text: secretDeliveryText(true), isError: true })
        );
      }).pipe(Effect.scoped),
    SECRET_LIMIT
  );

  it.effect(
    "hides the tool from a judge, so its call is refused and asks nothing",
    () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const threadId = thread("thr_secret_judge");

        yield* start(rig, threadId, "judge");

        const { pi } = yield* rig.kit.current;

        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            result: Option.map(
              resultOf(yield* pi.readEntries(threadId)),
              ({ text, isError }) => ({ text, isError })
            ),
            asked: yield* Queue.size(rig.asked),
          },
          {
            result: Option.some({ text: JUDGE_REFUSAL, isError: true }),
            asked: 0,
          }
        );
        assert.deepStrictEqual(
          ROLES.filter((role) =>
            hiddenToolsOf(role).includes(REQUEST_SECRET_TOOL)
          ),
          ["judge"]
        );
      }).pipe(Effect.scoped),
    SECRET_LIMIT
  );

  it.effect(
    "tells the model to try once more when the request cannot be put to the user",
    () =>
      Effect.gen(function* () {
        const rig = yield* rigWith(
          undefined,
          Effect.fail(
            new ApprovalRequestFailed({
              approvalId: APPROVAL,
              message: "the brain is busy",
              retryable: true,
            })
          )
        );
        const threadId = thread("thr_secret_unavailable");

        yield* start(rig, threadId);

        const { pi } = yield* rig.kit.current;

        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          Option.map(
            resultOf(yield* pi.readEntries(threadId)),
            ({ text, isError }) => ({ text, isError })
          ),
          Option.some({ text: secretUnavailableText(true), isError: true })
        );
      }).pipe(Effect.scoped),
    SECRET_LIMIT
  );

  it.effect(
    "asks once and delivers once when the brain restarts while the call waits",
    () =>
      Effect.gen(function* () {
        const rig = yield* rigWith();
        const threadId = thread("thr_secret_reopened");

        yield* start(rig, threadId);

        const seen = yield* answered(
          rig,
          threadId,
          secretAnswer("provided"),
          true
        );

        assert.deepStrictEqual(
          {
            outcome: seen.outcome,
            result: Option.map(seen.result, ({ outcome }) => outcome),
            askedAgain: seen.askedAgain,
            deliveries: seen.deliveries,
          },
          {
            outcome: "delivered",
            result: Option.some(Option.some<SecretOutcome>("provided")),
            askedAgain: 0,
            deliveries: 1,
          }
        );
      }).pipe(Effect.scoped),
    SECRET_LIMIT
  );
});
