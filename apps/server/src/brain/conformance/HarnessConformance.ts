import { applyThreadStreamItem } from "@cairn/client-logic/ThreadView";
import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import { ApprovalId, ProjectId, ThreadId } from "@cairn/protocol/Ids";
import type { SubmissionId } from "@cairn/protocol/Ids";
import { DEFAULT_RUNTIME_MODE } from "@cairn/protocol/Policy";
import { VISIBLE_DOCUMENTS } from "@cairn/protocol/Thread";
import type { ThreadStreamItem } from "@cairn/protocol/Thread";
import {
  Clock,
  Duration,
  Effect,
  Fiber,
  Match,
  Option,
  Predicate,
  Ref,
  Result,
  Schema,
  Stream,
} from "effect";
import type { Scope } from "effect";
import type { describe, it } from "vitest";

import { TEST_SLACK } from "../../EventuallyTestKit.ts";
import { FAUX_MODEL } from "../FauxModels.ts";
import { HarnessEvent } from "../HarnessSeam.ts";
import type {
  ApprovalAnswerInput,
  HarnessError,
  HarnessSeam,
  HarnessTurnInput,
} from "../HarnessSeam.ts";
import type { Mutation, MutationState } from "./Mutations.ts";
import { breakSeam, faultsOf } from "./Mutations.ts";
import {
  COMMITTED_MESSAGE_KINDS,
  jsonContains,
  jsonEquals,
  normalizeDeviceView,
  normalizeEntries,
  normalizeEntry,
  normalizeInspection,
  normalizeText,
  normalizeView,
  pendingApprovalIds,
  statusesIn,
  valueAt,
  visibleEntries,
} from "./Normalize.ts";
import { responseScript } from "./ResponseScript.ts";
import type { MakeTarget } from "./Targets.ts";
import {
  maskThreadIds,
  threadAliasesOf,
  PARENT_ALIAS,
  resolveAliases,
} from "./ThreadAliases.ts";
import type {
  EntryImageLine,
  EntryLine,
  HistoryLine,
  InputLine,
  ModelLine,
  Scenario,
  TranscriptLine,
} from "./Transcript.ts";

type Json = Schema.Json;

const STREAM_DOCUMENT_KINDS = VISIBLE_DOCUMENTS.filter((kind) =>
  kind.startsWith("cairn.")
);

const THREAD_ID = ThreadId.make("0190f0c0-0000-7000-8000-000000000001");

const PROJECT_ID = ProjectId.make("conformance");

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const POLL = Duration.millis(20);

const SUBSCRIBE_SETTLE = Duration.millis(100);

class ScenarioFailure extends Schema.TaggedError<ScenarioFailure>()(
  "ScenarioFailure",
  { message: Schema.String }
) {}

export interface ScenarioOutcome {
  readonly scenario: string;
  readonly failure: Option.Option<string>;
  readonly record: Json;
}

export interface RunOptions {
  readonly timeout: Duration.Duration;
  readonly mutations: ReadonlySet<Mutation>;
  readonly awaitAtRest: boolean;
}

const encodeEvent = Schema.encodeSync(Schema.toCodecJson(HarnessEvent));

const decodeApprovalId = Schema.decodeEffect(ApprovalId);

const isModelLine = (line: TranscriptLine): line is ModelLine =>
  line.type === "model";

const isEvent =
  <K extends HarnessEvent["_tag"]>(tag: K) =>
  (event: HarnessEvent): event is Extract<HarnessEvent, { readonly _tag: K }> =>
    Predicate.isTagged(event, tag);

const isRunStarted = isEvent("RunStarted");

const isRunTerminal = isEvent("RunTerminal");

const isMessageCommitted = isEvent("MessageCommitted");

const sameStatuses = (
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>
) =>
  a.size === b.size && [...a].every(([key, status]) => b.get(key) === status);

interface Masked {
  readonly [key: string]: Json;
}

const maskEvent = (
  event: HarnessEvent,
  aliasOf: (threadId: ThreadId) => string
): Option.Option<Masked> => {
  const masked = Match.value(event).pipe(
    Match.tagsExhaustive({
      ThreadEnsured: (found) =>
        Option.some<Masked>(
          Option.match(found.parent, {
            onNone: () => ({ event: "ThreadEnsured" }),
            onSome: (parent) => ({
              event: "ThreadEnsured",
              parent: aliasOf(parent),
            }),
          })
        ),
      RunStarted: () => Option.some<Masked>({ event: "RunStarted" }),
      RunTerminal: (found) =>
        Option.some<Masked>({
          event: found._tag,
          status: found.status,
          failure: Option.match(found.failure, {
            onNone: () => null,
            onSome: (failure) => failure.class,
          }),
        }),
      MessageCommitted: (found) =>
        Option.some<Masked>({
          event: found._tag,
          role: found.role,
          text: normalizeText(found.text),
        }),
      QueueChanged: () => Option.none<Masked>(),
      RuntimeRequestUpdated: (found) =>
        Option.some<Masked>({ event: found._tag, status: found.status }),
      UsageUpdated: () => Option.none<Masked>(),
      SubagentUpdated: (found) =>
        Option.some<Masked>({
          event: found._tag,
          child: aliasOf(found.child),
          status: found.status,
        }),
      SubagentTallyUpdated: () => Option.none<Masked>(),
      GoalUpdated: () => Option.none<Masked>(),
      CompactionStarted: () =>
        Option.some<Masked>({ event: "CompactionStarted" }),
      CompactionEnded: (found) =>
        Option.some<Masked>({ event: found._tag, failed: found.failed }),
    })
  );

  const thread = aliasOf(event.threadId);

  return thread === PARENT_ALIAS
    ? masked
    : Option.map(masked, (found) => ({ thread, ...found }));
};

const describeLine = (index: number, line: TranscriptLine) =>
  `line ${index + 1} (${JSON.stringify(line)})`;

const turnInput = (line: InputLine): HarnessTurnInput => {
  const text = {
    type: "text" as const,
    text: (line.text ?? "").repeat(line.repeat ?? 1),
  };

  let whenBusy: HarnessTurnInput["whenBusy"] = line.whenBusy ?? "followUp";

  if (line.step === "steer") {
    whenBusy = "steer";
  } else if (line.step === "follow_up") {
    whenBusy = "followUp";
  }

  return {
    requestId: line.requestId ?? "missing-request-id",
    content:
      line.image === true
        ? [text, { type: "image", data: PNG_BASE64, mimeType: "image/png" }]
        : [text],
    entry: Option.none(),
    whenBusy,
  };
};

const answerOf = (line: InputLine): ApprovalAnswerInput => ({
  decision: line.decision ?? "accept",
  reason: Option.fromUndefinedOr(line.reason),
  answers: Option.orElse(Option.fromUndefinedOr(line.answers), () =>
    line.answer === undefined && line.picks === undefined
      ? Option.none()
      : Option.some([
          {
            index: 0,
            picks: line.picks === undefined ? [] : [...line.picks],
            custom: line.answer ?? null,
          },
        ])
  ),
  launch: Option.none(),
});

const eventually = <A>(
  timeout: Duration.Duration,
  where: string,
  check: Effect.Effect<Result.Result<A, string>>
) =>
  Effect.gen(function* () {
    const deadline =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(timeout);

    let outcome = yield* check;

    while (Result.isFailure(outcome)) {
      if ((yield* Clock.currentTimeMillis) > deadline) {
        return yield* new ScenarioFailure({
          message: `${where}: ${outcome.failure}`,
        });
      }

      yield* Effect.sleep(POLL);
      outcome = yield* check;
    }

    return outcome.success;
  });

const holds = (complaint: Option.Option<string>) =>
  Option.match(complaint, {
    onNone: () => Result.succeedNone,
    onSome: (text) => Result.fail(text),
  });

const refused = (call: string, failure: HarnessError) =>
  Result.fail(`${call} failed with ${failure.reason}: ${failure.message}`);

const fromSeam = (where: string) => (failure: HarnessError) =>
  new ScenarioFailure({ message: `${where}: ${failure.message}` });

const applyFrame =
  (client: Ref.Ref<Option.Option<ThreadViewState>>) =>
  (item: ThreadStreamItem) =>
    Effect.gen(function* () {
      const next = applyThreadStreamItem(yield* Ref.get(client), item);

      if (Result.isFailure(next)) {
        return yield* new ScenarioFailure({
          message: next.failure.message,
        });
      }

      return yield* Ref.set(client, Option.some(next.success));
    });

const followDevice = (
  seam: HarnessSeam["Service"],
  threadId: ThreadId,
  view: Ref.Ref<Option.Option<ThreadViewState>>
) =>
  Effect.gen(function* () {
    yield* Ref.set(view, Option.none());
    yield* seam
      .watch(threadId)
      .pipe(Stream.runForEach(applyFrame(view)), Effect.ignore);
    yield* Effect.sleep(POLL);
  }).pipe(Effect.forever);

const deviceKey = (alias: string | undefined, device: string) =>
  `${alias ?? PARENT_ALIAS}/${device}`;

export const runScenario = (
  scenario: Scenario,
  makeTarget: MakeTarget,
  options: RunOptions
): Effect.Effect<ScenarioOutcome> =>
  Effect.scoped(
    Effect.gen(function* () {
      const aliases = threadAliasesOf(THREAD_ID);

      const script = yield* responseScript(
        scenario.lines.filter(isModelLine),
        aliases
      );

      const target = yield* makeTarget(script, faultsOf(options.mutations));
      const events: Array<HarnessEvent> = [];

      const views = new Map<
        ThreadId,
        Ref.Ref<Option.Option<ThreadViewState>>
      >();

      const devices = new Map<
        string,
        {
          readonly threadId: ThreadId;
          readonly view: Ref.Ref<Option.Option<ThreadViewState>>;
        }
      >();

      const looked = new Map<string, string>();
      const submissions = new Map<string, SubmissionId>();
      const feeds: Array<Fiber.Fiber<void>> = [];
      const mutationState: MutationState = { inputs: new Map() };
      const progress = { cursor: 0, ensured: false, subscribed: false };

      let wrapped = Option.none<{
        readonly inner: HarnessSeam["Service"];
        readonly seam: HarnessSeam["Service"];
      }>();

      const seamNow = Effect.map(target.seam, (inner) => {
        if (Option.isSome(wrapped) && wrapped.value.inner === inner) {
          return wrapped.value.seam;
        }

        const seam = breakSeam(inner, options.mutations, mutationState);

        wrapped = Option.some({ inner, seam });

        return seam;
      });

      const clientOf = Effect.fnUntraced(function* (threadId: ThreadId) {
        const existing = views.get(threadId);

        if (existing !== undefined) {
          return existing;
        }

        const created = yield* Ref.make(Option.none<ThreadViewState>());

        views.set(threadId, created);

        return created;
      });

      const follow = (seam: HarnessSeam["Service"], threadId: ThreadId) =>
        Effect.gen(function* () {
          const client = yield* clientOf(threadId);
          const own = threadId === THREAD_ID;

          if (!own || (progress.ensured && !progress.subscribed)) {
            yield* Ref.set(client, Option.none());
            yield* seam
              .watch(threadId)
              .pipe(Stream.runForEach(applyFrame(client)), Effect.ignore);
          }

          yield* Effect.sleep(POLL);
        }).pipe(Effect.forever);

      const startFeeds = Effect.gen(function* () {
        const seam = yield* seamNow;

        feeds.push(
          yield* seam.events.pipe(
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                events.push(event);

                const child = aliases.learn(event);

                if (Option.isSome(child)) {
                  feeds.push(
                    yield* follow(seam, child.value).pipe(Effect.forkScoped)
                  );
                }
              })
            ),
            Effect.forkScoped
          )
        );

        for (const threadId of aliases.threads()) {
          feeds.push(yield* follow(seam, threadId).pipe(Effect.forkScoped));
        }

        for (const device of devices.values()) {
          feeds.push(
            yield* followDevice(seam, device.threadId, device.view).pipe(
              Effect.forkScoped
            )
          );
        }

        yield* Effect.sleep(Duration.millis(30));
        yield* target.resume;
      });

      const restart = Effect.gen(function* () {
        yield* Effect.forEach(feeds.splice(0), Fiber.interrupt, {
          discard: true,
        });
        yield* target.restart;
        yield* startFeeds;
      });

      const normalized = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const client = views.get(threadId);

          if (client === undefined) {
            return Option.none<Json>();
          }

          return Option.map(yield* Ref.get(client), (state) =>
            normalizeView(state.view)
          );
        });

      const threadOf = (where: string, alias: string | undefined) =>
        eventually(
          options.timeout,
          where,
          Effect.sync(() =>
            Option.match(aliases.idOf(alias ?? PARENT_ALIAS), {
              onNone: () =>
                Result.fail(`no thread is known as ${alias ?? PARENT_ALIAS}`),
              onSome: (found) => Result.succeed(found),
            })
          )
        );

      const ensure = (where: string, line: InputLine) =>
        Effect.flatMap(seamNow, (seam) =>
          seam
            .ensureThread({
              threadId: THREAD_ID,
              projectId: PROJECT_ID,
              model: FAUX_MODEL,
              thinkingLevel: "off",
              cwd: process.cwd(),
              instructions: Option.none(),
              runtimeMode: line.runtimeMode ?? DEFAULT_RUNTIME_MODE,
            })
            .pipe(Effect.mapError(fromSeam(where)))
        );

      const configureStep = Effect.fn("Conformance.configure")(function* (
        where: string,
        line: InputLine
      ) {
        const seam = yield* seamNow;
        const expected = line.expect?.error;

        const result = yield* Effect.result(
          seam.configure(THREAD_ID, {
            model: Option.none(),
            thinkingLevel: Option.none(),
            cwd: Option.none(),
            runtimeMode: Option.fromUndefinedOr(line.runtimeMode),
          })
        );

        if (Result.isFailure(result)) {
          return expected === result.failure.reason
            ? yield* Effect.void
            : yield* new ScenarioFailure({
                message: `${where}: configure failed with ${result.failure.reason}: ${result.failure.message}`,
              });
        }

        return expected === undefined
          ? yield* Effect.void
          : yield* new ScenarioFailure({
              message: `${where}: configure succeeded, expected ${expected}`,
            });
      });

      const submitStep = Effect.fn("Conformance.submit")(function* (
        where: string,
        line: InputLine
      ) {
        const seam = yield* seamNow;
        const expect = line.expect ?? {};
        const threadId = yield* threadOf(where, line.thread);

        const result = yield* Effect.result(
          seam.submit(threadId, turnInput(line))
        );

        if (Result.isFailure(result)) {
          return expect.error === result.failure.reason
            ? yield* Effect.void
            : yield* new ScenarioFailure({
                message: `${where}: submit failed with ${result.failure.reason}: ${result.failure.message}`,
              });
        }

        if (expect.error === undefined) {
          const earlier = Option.fromUndefinedOr(
            submissions.get(expect.sameSubmissionAs ?? "")
          );

          if (
            expect.sameSubmissionAs !== undefined &&
            !Option.contains(earlier, result.success.submissionId)
          ) {
            return yield* new ScenarioFailure({
              message: `${where}: submission ${result.success.submissionId} differs from the one of ${expect.sameSubmissionAs}`,
            });
          }

          submissions.set(line.requestId ?? "", result.success.submissionId);

          return yield* Effect.void;
        }

        return yield* new ScenarioFailure({
          message: `${where}: submit succeeded, expected ${expect.error}`,
        });
      });

      const withdrawStep = Effect.fn("Conformance.withdraw")(function* (
        where: string,
        line: InputLine
      ) {
        const seam = yield* seamNow;
        const threadId = yield* threadOf(where, line.thread);
        const submissionId = submissions.get(line.requestId ?? "");

        if (submissionId === undefined) {
          return yield* new ScenarioFailure({
            message: `${where}: no submission for ${line.requestId ?? "(none)"}`,
          });
        }

        const result = yield* seam
          .withdraw(threadId, submissionId)
          .pipe(Effect.mapError(fromSeam(where)));

        const expected = line.expect?.withdrawn;

        if (expected !== undefined && expected !== result.withdrawn) {
          return yield* new ScenarioFailure({
            message: `${where}: withdrawn was ${result.withdrawn}`,
          });
        }

        return yield* Effect.void;
      });

      const answered = new Set<string>();

      const clientFor = (where: string, line: InputLine) =>
        Effect.gen(function* () {
          const threadId = yield* threadOf(where, line.thread);

          if (line.device === undefined) {
            return { threadId, client: yield* clientOf(threadId) };
          }

          const device = devices.get(deviceKey(line.thread, line.device));

          if (device === undefined) {
            return yield* new ScenarioFailure({
              message: `${where}: no device ${line.device} is open on ${line.thread ?? PARENT_ALIAS}`,
            });
          }

          return { threadId, client: device.view };
        });

      const pendingIn = (
        where: string,
        threadId: ThreadId,
        client: Ref.Ref<Option.Option<ThreadViewState>>
      ) =>
        Effect.gen(function* () {
          const found = yield* eventually(
            options.timeout,
            where,
            Effect.map(Ref.get(client), (state) =>
              Option.match(
                Option.flatMap(state, (view) =>
                  Option.fromUndefinedOr(
                    pendingApprovalIds(view.view).find(
                      (id) => !answered.has(`${threadId}:${id}`)
                    )
                  )
                ),
                {
                  onNone: () =>
                    Result.fail("no pending approval in the client's view"),
                  onSome: (id) => Result.succeed(id),
                }
              )
            )
          );

          return yield* decodeApprovalId(found).pipe(
            Effect.mapError(
              () => new ScenarioFailure({ message: `${where}: no approval id` })
            )
          );
        });

      const lookedAt = (where: string, line: InputLine) =>
        Effect.gen(function* () {
          const seen = looked.get(deviceKey(line.thread, line.device ?? ""));

          if (seen === undefined) {
            return yield* new ScenarioFailure({
              message: `${where}: device ${line.device ?? "(none)"} looked at no record`,
            });
          }

          return yield* decodeApprovalId(seen).pipe(
            Effect.mapError(
              () => new ScenarioFailure({ message: `${where}: no approval id` })
            )
          );
        });

      const respondStep = Effect.fn("Conformance.respond")(function* (
        where: string,
        line: InputLine
      ) {
        const seam = yield* seamNow;
        const { threadId, client } = yield* clientFor(where, line);

        const approvalId =
          line.stale === true
            ? yield* lookedAt(where, line)
            : yield* pendingIn(where, threadId, client);

        const result = yield* Effect.result(
          seam.respond(threadId, approvalId, answerOf(line))
        );

        if (Result.isSuccess(result)) {
          answered.add(`${threadId}:${approvalId}`);
        }

        const expected = line.expect?.error;

        if (Result.isFailure(result)) {
          return expected === result.failure.reason
            ? yield* Effect.void
            : yield* new ScenarioFailure({
                message: `${where}: respond failed with ${result.failure.reason}: ${result.failure.message}`,
              });
        }

        return expected === undefined
          ? yield* Effect.void
          : yield* new ScenarioFailure({
              message: `${where}: respond succeeded, expected ${expected}`,
            });
      });

      const openDeviceStep = Effect.fn("Conformance.openDevice")(function* (
        where: string,
        line: InputLine
      ) {
        const seam = yield* seamNow;
        const threadId = yield* threadOf(where, line.thread);
        const key = deviceKey(line.thread, line.device ?? "device");

        if (devices.has(key)) {
          return yield* new ScenarioFailure({
            message: `${where}: device ${key} is already open`,
          });
        }

        const view = yield* Ref.make(Option.none<ThreadViewState>());

        devices.set(key, { threadId, view });
        feeds.push(
          yield* followDevice(seam, threadId, view).pipe(Effect.forkScoped)
        );

        return yield* Effect.sleep(SUBSCRIBE_SETTLE);
      });

      const lookStep = Effect.fn("Conformance.look")(function* (
        where: string,
        line: InputLine
      ) {
        const { threadId, client } = yield* clientFor(where, line);
        const approvalId = yield* pendingIn(where, threadId, client);

        looked.set(deviceKey(line.thread, line.device ?? ""), approvalId);
      });

      const respondRaceStep = Effect.fn("Conformance.respondRace")(function* (
        where: string,
        line: InputLine
      ) {
        const seam = yield* seamNow;

        const targets = yield* Effect.forEach(line.threads ?? [], (alias) =>
          Effect.gen(function* () {
            const threadId = yield* threadOf(where, alias);
            const client = yield* clientOf(threadId);

            return {
              threadId,
              approvalId: yield* pendingIn(where, threadId, client),
            };
          })
        );

        for (const { threadId, approvalId } of targets) {
          answered.add(`${threadId}:${approvalId}`);
        }

        yield* Effect.forEach(
          targets,
          ({ threadId, approvalId }) =>
            seam
              .respond(threadId, approvalId, answerOf(line))
              .pipe(Effect.mapError(fromSeam(where))),
          { concurrency: "unbounded", discard: true }
        );
      });

      const stopStep =
        (clearQueue: boolean, subagents: "keep" | "stop") =>
        (where: string, line: InputLine) =>
          Effect.gen(function* () {
            const seam = yield* seamNow;
            const threadId = yield* threadOf(where, line.thread);

            yield* seam
              .stop(threadId, { clearQueue, subagents })
              .pipe(Effect.mapError(fromSeam(where)));
          });

      const modeStep = Effect.fn("Conformance.mode")(function* (
        where: string,
        line: InputLine
      ) {
        const seam = yield* seamNow;
        const threadId = yield* threadOf(where, line.thread);

        const result = yield* Effect.result(
          seam.configure(threadId, {
            model: Option.none(),
            thinkingLevel: Option.none(),
            cwd: Option.none(),
            runtimeMode: Option.some(line.mode ?? "full-access"),
          })
        );

        const expected = line.expect?.error;

        if (Result.isFailure(result)) {
          return expected === result.failure.reason
            ? yield* Effect.void
            : yield* new ScenarioFailure({
                message: `${where}: mode failed with ${result.failure.reason}: ${result.failure.message}`,
              });
        }

        return expected === undefined
          ? yield* Effect.void
          : yield* new ScenarioFailure({
              message: `${where}: mode succeeded, expected ${expected}`,
            });
      });

      const inputSteps: Record<
        InputLine["step"],
        (
          where: string,
          line: InputLine
        ) => Effect.Effect<void, ScenarioFailure, Scope.Scope>
      > = {
        ensure: (where, line) =>
          Effect.map(ensure(where, line), () => {
            progress.ensured = true;
          }),
        ensure_race: (where, line) =>
          Effect.gen(function* () {
            const [a, b] = yield* Effect.all(
              [ensure(where, line), ensure(where, line)],
              { concurrency: 2 }
            );

            progress.ensured = true;

            if (
              line.expect?.sameConversation === true &&
              a.conversationId !== b.conversationId
            ) {
              return yield* new ScenarioFailure({
                message: `${where}: raced ensures made conversations ${a.conversationId} and ${b.conversationId}`,
              });
            }

            return yield* Effect.void;
          }),
        subscribe: () =>
          Effect.gen(function* () {
            const seam = yield* seamNow;
            const client = yield* clientOf(THREAD_ID);

            progress.subscribed = true;

            yield* Stream.unwrap(
              Effect.as(seam.whenEnsured(THREAD_ID), seam.watch(THREAD_ID))
            ).pipe(
              Stream.runForEach(applyFrame(client)),
              Effect.ignore,
              Effect.forkScoped
            );
            yield* Effect.sleep(SUBSCRIBE_SETTLE);
          }),
        configure: configureStep,
        message: submitStep,
        steer: submitStep,
        follow_up: submitStep,
        stop: stopStep(false, "keep"),
        stop_clear: stopStep(true, "keep"),
        stop_all: stopStep(false, "stop"),
        remove: stopStep(true, "stop"),
        withdraw: withdrawStep,
        respond: respondStep,
        respond_race: respondRaceStep,
        mode: modeStep,
        compact: (where) =>
          Effect.flatMap(seamNow, (seam) =>
            seam
              .compact(THREAD_ID, Option.none())
              .pipe(Effect.mapError(fromSeam(where)))
          ),
        restart: () => restart,
        open_device: openDeviceStep,
        look: lookStep,
      };

      const findEvent = (expected: Json) =>
        Effect.sync(() => {
          const wanted = resolveAliases(expected, aliases);

          const found = events.findIndex(
            (event, at) =>
              at >= progress.cursor && jsonContains(wanted, encodeEvent(event))
          );

          if (found === -1) {
            return Result.fail(
              `no such event after position ${progress.cursor}; seen ${JSON.stringify(events.slice(progress.cursor).map((event) => event._tag))}`
            );
          }

          progress.cursor = found + 1;

          return Result.succeedNone;
        });

      const countEvents = (expected: Json, count: number) =>
        Effect.sync(() => {
          const wanted = resolveAliases(expected, aliases);

          const counted = events.filter((event) =>
            jsonContains(wanted, encodeEvent(event))
          ).length;

          return holds(
            counted === count
              ? Option.none()
              : Option.some(`counted ${counted}`)
          );
        });

      const viewAt = (
        alias: string | undefined,
        device: string | undefined,
        path: ReadonlyArray<string | number>,
        equals: Json,
        match: "equals" | "includes"
      ) =>
        Effect.gen(function* () {
          const threadId = aliases.idOf(alias ?? PARENT_ALIAS);

          if (Option.isNone(threadId)) {
            return Result.fail(
              `no thread is known as ${alias ?? PARENT_ALIAS}`
            );
          }

          const named =
            device === undefined
              ? undefined
              : devices.get(deviceKey(alias, device));

          if (device !== undefined && named === undefined) {
            return Result.fail(`no device ${device} is open`);
          }

          const view =
            named === undefined
              ? yield* normalized(threadId.value)
              : Option.map(yield* Ref.get(named.view), (state) =>
                  normalizeDeviceView(state.view)
                );

          if (Option.isNone(view)) {
            return Result.fail("the client has no snapshot");
          }

          const value = valueAt(view.value, path);

          const wanted = resolveAliases(equals, aliases);

          const found = Option.exists(value, (at) =>
            match === "includes"
              ? Array.isArray(at) &&
                at.some((element: Json) => jsonEquals(element, wanted))
              : jsonEquals(at, wanted)
          );

          if (found) {
            return Result.succeedNone;
          }

          return Result.fail(
            `found ${JSON.stringify(Option.getOrNull(value))} in ${JSON.stringify(view.value)}`
          );
        });

      const requestAt = (
        alias: string | undefined,
        index: number,
        wants: {
          readonly includesTools?: ReadonlyArray<string>;
          readonly excludesTools?: ReadonlyArray<string>;
          readonly firstInput?: string;
        }
      ) =>
        Effect.sync(() => {
          const threadId = aliases.idOf(alias ?? PARENT_ALIAS);

          if (Option.isNone(threadId)) {
            return Result.fail(
              `no thread is known as ${alias ?? PARENT_ALIAS}`
            );
          }

          const request = script.requestsOf(threadId.value).at(index);

          if (request === undefined) {
            return Result.fail(`no request ${index} was made`);
          }

          const missing = (wants.includesTools ?? []).filter(
            (name) => !request.tools.includes(name)
          );

          const extra = (wants.excludesTools ?? []).filter((name) =>
            request.tools.includes(name)
          );

          const input = resolveAliases(wants.firstInput ?? null, aliases);

          if (
            missing.length > 0 ||
            extra.length > 0 ||
            (wants.firstInput !== undefined && input !== request.firstInput)
          ) {
            return Result.fail(
              `request ${index} offered ${JSON.stringify(request.tools)} and began ${JSON.stringify(request.firstInput)}`
            );
          }

          return Result.succeedNone;
        });

      const aliasOf = (threadId: ThreadId) =>
        Option.getOrElse(aliases.aliasOf(threadId), () => "unknown");

      const entryAt = (alias: string | undefined, at: number) =>
        Effect.gen(function* () {
          const threadId = aliases.idOf(alias ?? PARENT_ALIAS);

          if (Option.isNone(threadId)) {
            return Result.fail(
              `no thread is known as ${alias ?? PARENT_ALIAS}`
            );
          }

          const client = views.get(threadId.value);

          const state =
            client === undefined
              ? Option.none<ThreadViewState>()
              : yield* Ref.get(client);

          if (Option.isNone(state)) {
            return Result.fail("the client has no snapshot");
          }

          const found = visibleEntries(state.value.view.entries).at(at);

          if (found === undefined) {
            return Result.fail(`the client holds no visible entry ${at}`);
          }

          return Result.succeed({
            threadId: threadId.value,
            entryId: found.id,
          });
        });

      const compared = (read: Json, wanted: Json) =>
        jsonEquals(read, resolveAliases(wanted, aliases))
          ? Result.succeedNone
          : Result.fail(`read ${JSON.stringify(read)}`);

      const historyAt = (line: HistoryLine) =>
        Effect.gen(function* () {
          const located = yield* entryAt(line.thread, line.before);

          if (Result.isFailure(located)) {
            return Result.fail(located.failure);
          }

          const seam = yield* seamNow;

          const page = yield* Effect.result(
            seam.history(located.success.threadId, {
              before: located.success.entryId,
              limit: line.limit,
            })
          );

          if (Result.isFailure(page)) {
            return refused("history", page.failure);
          }

          return compared(
            {
              entries: normalizeEntries(page.success.entries),
              hasMore: page.success.hasMore,
            },
            { entries: line.entries, hasMore: line.hasMore }
          );
        });

      const entryRead = (line: EntryLine) =>
        Effect.gen(function* () {
          const located = yield* entryAt(line.thread, line.at);

          if (Result.isFailure(located)) {
            return Result.fail(located.failure);
          }

          const seam = yield* seamNow;

          const read = yield* Effect.result(
            seam.entry(located.success.threadId, located.success.entryId)
          );

          if (Result.isFailure(read)) {
            return refused("entry", read.failure);
          }

          return compared(
            {
              entry: normalizeEntry(read.success.entry),
              truncated: read.success.truncated,
            },
            { entry: line.equals, truncated: line.truncated }
          );
        });

      const imageRead = (line: EntryImageLine) =>
        Effect.gen(function* () {
          const located = yield* entryAt(line.thread, line.at);

          if (Result.isFailure(located)) {
            return Result.fail(located.failure);
          }

          const seam = yield* seamNow;

          const read = yield* Effect.result(
            seam.entryImage(
              located.success.threadId,
              located.success.entryId,
              line.index
            )
          );

          if (Result.isFailure(read)) {
            return refused("entryImage", read.failure);
          }

          return compared(
            {
              mimeType: read.success.mimeType,
              base64: Buffer.from(read.success.bytes).toString("base64"),
            },
            { mimeType: line.mimeType, base64: line.base64 }
          );
        });

      const inspection = (threads: Json) =>
        Effect.gen(function* () {
          const seam = yield* seamNow;
          const read = yield* Effect.result(seam.inspect);

          if (Result.isFailure(read)) {
            return refused("inspect", read.failure);
          }

          const order = aliases.threads();

          const rank = (threadId: ThreadId) => {
            const at = order.indexOf(threadId);

            return at === -1 ? order.length : at;
          };

          return compared(
            normalizeInspection(read.success, aliasOf, rank),
            threads
          );
        });

      const play = (where: string, line: TranscriptLine) =>
        Match.value(line).pipe(
          Match.discriminatorsExhaustive("type")({
            transcript_start: () => Effect.void,
            model: () => Effect.void,
            input: (found) => inputSteps[found.step](where, found),
            crash: () => restart,
            release: (found) => script.release(found.label),
            settle: (found) => Effect.sleep(Duration.millis(found.ms)),
            expect_event: (found) =>
              eventually(options.timeout, where, findEvent(found.event)),
            expect_event_count: (found) =>
              eventually(
                options.timeout,
                where,
                countEvents(found.event, found.count)
              ),
            expect_view: (found) =>
              eventually(
                options.timeout,
                where,
                viewAt(
                  found.thread,
                  found.device,
                  found.path,
                  found.equals,
                  found.match ?? "equals"
                )
              ),
            expect_request: (found) =>
              eventually(
                options.timeout,
                where,
                requestAt(found.thread, found.index, found)
              ),
            expect_history: (found) =>
              eventually(options.timeout, where, historyAt(found)),
            expect_entry: (found) =>
              eventually(options.timeout, where, entryRead(found)),
            expect_entry_image: (found) =>
              eventually(options.timeout, where, imageRead(found)),
            expect_inspect: (found) =>
              eventually(options.timeout, where, inspection(found.threads)),
          })
        );

      const documentsAgree = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const seam = yield* seamNow;
          const state = yield* Ref.get(yield* clientOf(threadId));

          if (Option.isNone(state)) {
            return Result.succeedNone;
          }

          const { docs } = state.value.view;

          for (const kind of STREAM_DOCUMENT_KINDS) {
            const read = yield* seam
              .document(threadId, kind)
              .pipe(Effect.map(Option.getOrNull), Effect.result);

            if (Result.isFailure(read)) {
              return Result.fail(
                `${kind} of ${threadId} failed: ${read.failure.message}`
              );
            }

            const held = docs[kind] ?? null;

            if (!jsonEquals(read.success, held)) {
              return Result.fail(
                `${kind} of ${threadId} read ${JSON.stringify(read.success)}, the stream holds ${JSON.stringify(held)}`
              );
            }
          }

          return Result.succeedNone;
        });

      const notAtRest = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const client = views.get(threadId);

          const state =
            client === undefined
              ? Option.none<ThreadViewState>()
              : yield* Ref.get(client);

          if (Option.isNone(state)) {
            return Option.some("its client has no snapshot");
          }

          const { view } = state.value;
          const own = events.filter((event) => event.threadId === threadId);

          const run = own.findLast(
            (event) => isRunStarted(event) || isRunTerminal(event)
          );

          if (run !== undefined && isRunStarted(run)) {
            return Option.some("its run has not ended in the events");
          }

          if (
            Option.exists(
              valueAt(normalizeView(view), ["running"]),
              (running) => running === true
            )
          ) {
            return Option.some("its run has not ended in its client's view");
          }

          const committed = own.findLast(isMessageCommitted)?.entryId;

          const shown = view.entries.findLast((entry) =>
            COMMITTED_MESSAGE_KINDS.has(entry.kind)
          )?.id;

          if (committed !== shown) {
            return Option.some(
              `its last committed message is entry ${committed ?? "none"} in the events, ${shown ?? "none"} in its client's view`
            );
          }

          const approvals = new Map(
            own
              .values()
              .filter(isEvent("RuntimeRequestUpdated"))
              .map((event) => [event.id, event.status] as const)
          );

          if (
            !sameStatuses(approvals, statusesIn(view, "cairn.approvals", "id"))
          ) {
            return Option.some(
              "the events and its client's view disagree on its approval records"
            );
          }

          const children = new Map(
            own
              .values()
              .filter(isEvent("SubagentUpdated"))
              .map((event) => [event.child, event.status] as const)
          );

          if (
            !sameStatuses(
              children,
              statusesIn(view, "cairn.subagents", "threadId")
            )
          ) {
            return Option.some(
              "the events and its client's view disagree on its children"
            );
          }

          return Option.none<string>();
        });

      const allAtRest = Effect.gen(function* () {
        for (const threadId of aliases.threads()) {
          const complaint = yield* notAtRest(threadId);

          if (Option.isSome(complaint)) {
            return Result.fail(`${aliasOf(threadId)}: ${complaint.value}`);
          }
        }

        return Result.succeedNone;
      });

      const result = yield* Effect.result(
        Effect.gen(function* () {
          yield* startFeeds;

          for (const [index, line] of scenario.lines.entries()) {
            yield* play(describeLine(index, line), line);
          }

          if (options.awaitAtRest) {
            yield* eventually(
              options.timeout,
              "every thread is at rest before the record",
              allAtRest
            );
          }

          for (const threadId of aliases.threads()) {
            yield* eventually(
              options.timeout,
              "documents read one at a time",
              documentsAgree(threadId)
            );
          }
        })
      );

      const order = aliases.threads();

      const ranked = events
        .map((event, at) => ({
          event,
          at,
          rank: order.indexOf(event.threadId),
        }))
        .toSorted((a, b) => a.rank - b.rank || a.at - b.at);

      const children: { [alias: string]: Json } = {};

      for (const threadId of order.slice(1)) {
        children[aliasOf(threadId)] = Option.getOrNull(
          yield* normalized(threadId)
        );
      }

      const record = {
        events: ranked.flatMap(({ event }) =>
          Option.toArray(maskEvent(event, aliasOf))
        ),
        view: Option.getOrNull(yield* normalized(THREAD_ID)),
      };

      return {
        scenario: scenario.name,
        failure: Result.match(result, {
          onFailure: (failure) => Option.some(failure.message),
          onSuccess: () => Option.none<string>(),
        }),
        record: maskThreadIds(
          order.length > 1 ? { ...record, children } : record,
          aliases
        ),
      };
    })
  );

export interface ConformanceRunner {
  readonly describe: typeof describe;
  readonly it: typeof it;
}

export const registerHarnessConformance = (
  runner: ConformanceRunner,
  name: string,
  makeTarget: MakeTarget,
  scenarios: ReadonlyArray<Scenario>,
  options: RunOptions
) => {
  runner.describe(name, () => {
    for (const scenario of scenarios) {
      runner.it(
        scenario.name,
        async () => {
          const outcome = await Effect.runPromise(
            runScenario(scenario, makeTarget, options)
          );

          if (Option.isSome(outcome.failure)) {
            throw new Error(`${scenario.name}: ${outcome.failure.value}`);
          }
        },
        60_000 * TEST_SLACK
      );
    }
  });
};
