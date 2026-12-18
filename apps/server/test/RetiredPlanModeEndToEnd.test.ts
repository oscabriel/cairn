import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  ArchiveThread,
  Thread,
  UnarchiveThread,
} from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { NO_LIMIT_BUDGET } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { durable } from "@cairn/harness/pi/Durable";
import { ThreadDoc } from "@cairn/harness/pi/ThreadDoc";
import { READ_ONLY_REFUSAL } from "@cairn/harness/tools/ApprovalGate";
import { BASH } from "@cairn/harness/tools/CodingTools";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option, Predicate, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";

import { peerToken } from "../src/auth/Tokens.ts";
import { SCRATCH_PROJECT_ID } from "../src/model/BootSeed.ts";
import {
  answerEach,
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  freePort,
  pairDevice,
  postJson,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const KEPT_AT = 1_765_000_000_000;

const PLANNED = ThreadId.make("t-plan-both-stores");

const RECORD_ONLY = ThreadId.make("t-plan-record-only");

const RECORD_AHEAD = ThreadId.make("t-plan-undelivered");

const ARCHIVED = ThreadId.make("t-plan-archived");

const CONVERSATION_BEHIND = ThreadId.make("t-default-undelivered");

const TOGGLED = ThreadId.make("t-plan-left");

const THREADS = [
  PLANNED,
  RECORD_ONLY,
  RECORD_AHEAD,
  ARCHIVED,
  CONVERSATION_BEHIND,
  TOGGLED,
];

type Interaction = "default" | "plan";

const RECORD_KEPT_AS: ReadonlyMap<ThreadId, Interaction> = new Map([
  [PLANNED, "plan"],
  [RECORD_ONLY, "plan"],
  [RECORD_AHEAD, "plan"],
  [ARCHIVED, "plan"],
  [CONVERSATION_BEHIND, "default"],
  [TOGGLED, "default"],
]);

const NOT_CARRIED: ReadonlySet<ThreadId> = new Set([
  PLANNED,
  RECORD_AHEAD,
  CONVERSATION_BEHIND,
]);

const CONVERSATION_KEPT_AS: ReadonlyMap<ThreadId, Interaction> = new Map([
  [PLANNED, "plan"],
  [RECORD_ONLY, "default"],
  [RECORD_AHEAD, "default"],
  [ARCHIVED, "default"],
  [CONVERSATION_BEHIND, "plan"],
  [TOGGLED, "default"],
]);

const idle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (found) => found
  );

const sendAsSystem = (brain: Brain, command: ArchiveThread | UnarchiveThread) =>
  brain.access.run(
    Effect.flatMap(Thread, (threads) => threads.send(command)).pipe(
      asSystem("test")
    )
  );

const keepConversationAs = (
  brain: Brain,
  threadId: ThreadId,
  interaction: Interaction
) =>
  Effect.gen(function* () {
    const conversationId = yield* brain.pi.conversationOf(threadId);

    yield* durable("keep-interaction", async (context) => {
      await brain.pi.harness.commit(async (tx) => {
        const doc = await tx.doc(ThreadDoc, conversationId);

        doc.interaction = interaction;
      }, context);
    });
  });

const conversationReadOnly = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId}'s conversation to be read only`,
    Effect.gen(function* () {
      const conversationId = yield* brain.pi.conversationOf(threadId);

      return yield* durable(
        "thread-doc",
        async (context) =>
          await brain.pi.harness.snapshot(ThreadDoc, conversationId, context)
      );
    }),
    (doc) => JSON.stringify(doc?.permissions).includes("read-only")
  );

const fieldsOf = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? Object.fromEntries(Object.entries(value)) : {};

const padded = (seq: number) => String(seq).padStart(12, "0");

const ROWS =
  "INSERT OR REPLACE INTO alchemy_domain_objects (object, key, value, at) VALUES (?, ?, ?, NULL)";

const keepRecordAs = (
  db: DatabaseSync,
  threadId: ThreadId,
  interaction: Interaction
) => {
  const object = `Cairn.ThreadAggregate/${threadId}`;
  const valueAt = (key: string): unknown => {
    const row = db
      .prepare(
        "SELECT value FROM alchemy_domain_objects WHERE object = ? AND key = ?"
      )
      .get(object, key);

    return row === undefined ? undefined : JSON.parse(String(row.value));
  };
  const write = (key: string, value: unknown) =>
    db.prepare(ROWS).run(object, key, JSON.stringify(value));
  const meta = fieldsOf(valueAt("meta"));
  const { heldByPlanMode: _held, ...state } = fieldsOf(meta.state);
  const seq = Number(meta.version) + 1;
  const staged = Number(valueAt("outbox-seq"));
  const event = { _tag: "InteractionModeChanged", interaction };
  const envelope = {
    id: threadId,
    stream: `Thread/${threadId}`,
    seq,
    at: KEPT_AT,
    commandId: `kept-${threadId}`,
    correlationId: `kept-${threadId}`,
  };
  const targets = [
    { kind: "view", name: "ThreadIndexView" },
    ...(NOT_CARRIED.has(threadId)
      ? [{ kind: "policy", name: "ApplyInteractionMode" }]
      : []),
  ];

  write("meta", { ...meta, state: { ...state, interaction }, version: seq });
  write(`event:${padded(seq)}`, { event, envelope });

  for (const [index, target] of targets.entries()) {
    write(`outbox:${padded(staged + index + 1)}`, {
      target,
      key: target.kind === "view" ? threadId : `Thread/${threadId}`,
      source: `Thread/${threadId}`,
      seq,
      origin: "Thread",
      tag: event._tag,
      event,
      envelope,
    });
  }

  write("outbox-seq", staged + targets.length);
};

const undelivered = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db
    .prepare(
      "SELECT count(*) AS count FROM alchemy_domain_objects WHERE key LIKE 'outbox:%' AND value LIKE '%InteractionModeChanged%'"
    )
    .get();

  db.close();

  return Number(rows?.count);
};

const modeIn = (detail: ThreadDetail | null) =>
  detail?.thread._tag === "Thread" ? detail.thread.permissions.mode : "absent";

const toolTexts = (brain: Brain, threadId: ThreadId) =>
  Effect.map(brain.pi.readEntries(threadId), (entries) =>
    entries
      .flatMap((entry) => entry.model ?? [])
      .flatMap((message) =>
        message.role === "toolResult"
          ? message.content.flatMap((block) =>
              block.type === "text" ? [block.text] : []
            )
          : []
      )
  );

class RetiredCommands extends RpcGroup.make(
  Rpc.make("SetInteractionMode", {
    payload: {
      commandId: Schema.optional(Schema.String),
      input: Schema.Struct({
        threadId: Schema.String,
        interaction: Schema.Literals(["default", "plan"]),
      }),
      consistency: Schema.optional(Schema.String),
    },
    success: Schema.Unknown,
  })
) {}

const sendRetiredCommand = (
  brain: Brain,
  token: string,
  threadId: ThreadId,
  interaction: Interaction
) =>
  Effect.gen(function* () {
    const client = yield* RpcClient.make(RetiredCommands);

    return yield* client.SetInteractionMode({
      input: { threadId, interaction },
    });
  }).pipe(
    Effect.exit,
    Effect.scoped,
    Effect.provide(
      RpcClient.layerProtocolHttp({
        url: brain.server.domainUrl,
        transformClient: HttpClient.mapRequest(
          HttpClientRequest.bearerToken(token)
        ),
      }).pipe(
        Layer.provide(
          Layer.merge(RpcSerialization.layerNdjson, FetchHttpClient.layer)
        )
      )
    )
  );

describe("a brain started on stores kept while threads had a plan mode", () => {
  it.live(
    "refuses the first write of each thread either store kept in plan mode, and leaves one that had left it as it was",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-retired-plan-");
        const dataDir = path.join(dir, "brain");
        const domainFile = path.join(dataDir, "domain.sqlite");
        const ran = (threadId: ThreadId) => path.join(dir, `${threadId}.txt`);
        const before = yield* bootBrain({ dataDir });
        const laptop = yield* pairDevice(before, "Planning laptop");

        for (const threadId of THREADS) {
          yield* withApi(before, laptop.token, (api) =>
            api.LaunchScratchThread(
              {
                threadId,
                projectId: SCRATCH_PROJECT_ID,
                launch: {
                  title: Option.none(),
                  model: Option.some(FAUX_MODEL),
                  workspace: { _tag: "ScratchDir", path: Option.none() },
                  modeCeiling: "full-access",
                  permissions: { mode: "full-access", allow: [] },
                  budget: NO_LIMIT_BUDGET,
                },
              },
              { consistency: "strong" }
            )
          );
          yield* idle(before, threadId);
          yield* keepConversationAs(
            before,
            threadId,
            CONVERSATION_KEPT_AS.get(threadId) ?? "default"
          );
        }

        yield* sendAsSystem(before, new ArchiveThread({ threadId: ARCHIVED }));
        yield* before.stop;

        const db = new DatabaseSync(domainFile);

        for (const threadId of THREADS) {
          keepRecordAs(db, threadId, RECORD_KEPT_AS.get(threadId) ?? "default");
        }

        db.close();

        const pending = undelivered(domainFile);
        const brain = yield* bootBrain({ dataDir });
        const phone = yield* pairDevice(brain, "Upgraded phone");

        yield* answerEach(brain, (asked) =>
          asked.answers(BASH)
            ? textTurn("Noted.")
            : toolTurn([
                [
                  BASH,
                  {
                    command: `touch ${JSON.stringify(Option.getOrElse(asked.lastUserText, () => "nowhere"))}`,
                  },
                ],
              ])
        );
        yield* sendAsSystem(brain, new UnarchiveThread({ threadId: ARCHIVED }));
        yield* conversationReadOnly(brain, ARCHIVED);

        const stale = yield* sendRetiredCommand(
          brain,
          phone.token,
          PLANNED,
          "default"
        );
        const outcomes: Array<{
          readonly threadId: ThreadId;
          readonly ran: boolean;
          readonly refused: boolean;
          readonly mode: string;
        }> = [];

        for (const threadId of THREADS) {
          yield* postJson(
            `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
            { text: ran(threadId) },
            bearer(phone.token)
          );

          const texts = yield* eventually(
            `${threadId} to answer its command`,
            toolTexts(brain, threadId),
            (found) => found.length > 0
          );

          yield* idle(brain, threadId);

          const detail = yield* withApi(brain, phone.token, (api) =>
            api.ThreadDetailView.get(threadId)
          );

          outcomes.push({
            threadId,
            ran: existsSync(ran(threadId)),
            refused: texts.some((text) => text.includes(READ_ONLY_REFUSAL)),
            mode: modeIn(detail),
          });
        }

        yield* brain.stop;

        expect({
          pending,
          pendingAfter: undelivered(domainFile),
          staleRefused: Exit.isFailure(stale),
          outcomes,
        }).toStrictEqual({
          pending: THREADS.length + NOT_CARRIED.size,
          pendingAfter: 0,
          staleRefused: true,
          outcomes: [
            { threadId: PLANNED, ran: false, refused: true, mode: "read-only" },
            {
              threadId: RECORD_ONLY,
              ran: false,
              refused: true,
              mode: "read-only",
            },
            {
              threadId: RECORD_AHEAD,
              ran: false,
              refused: true,
              mode: "read-only",
            },
            {
              threadId: ARCHIVED,
              ran: false,
              refused: true,
              mode: "read-only",
            },
            {
              threadId: CONVERSATION_BEHIND,
              ran: false,
              refused: true,
              mode: "full-access",
            },
            {
              threadId: TOGGLED,
              ran: true,
              refused: false,
              mode: "full-access",
            },
          ],
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});

const OLDER_BRAIN = BrainId.make("brain-older-owner");

const OLDER_SECRET = "older-owner-secret-0123456789abcdef";

const HOSTED = ThreadId.make("t-plan-hosted");

describe("a brain hosting a thread for a linked brain that still has plan mode", () => {
  it.live(
    "refuses the thread's next write once that brain turns plan mode on, and still does after it turns plan mode off",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-hosted-plan-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const phone = yield* pairDevice(brain, "Hosting phone");
        const code = yield* brain.server.authGate.issuePairingCode();
        const linked = yield* postJson(
          `${brain.server.baseUrl}/api/auth/pair`,
          {
            code: code.code,
            label: "Older brain",
            peer: {
              brainId: OLDER_BRAIN,
              name: "Older brain",
              baseUrl: `http://127.0.0.1:${String(yield* freePort)}`,
              secret: OLDER_SECRET,
            },
          }
        );
        const older = peerToken(OLDER_BRAIN, OLDER_SECRET);
        const parentThreadId = ThreadId.make("t-plan-owner");
        const mode = withApi(brain, phone.token, (api) =>
          Effect.map(api.ThreadDetailView.get(HOSTED), modeIn)
        );
        const tries = Effect.fnUntraced(function* (name: string) {
          const file = path.join(dir, `${name}.txt`);
          const before = (yield* toolTexts(brain, HOSTED)).length;

          yield* postJson(
            `${brain.server.baseUrl}/api/threads/${HOSTED}/messages`,
            { text: file },
            bearer(phone.token)
          );

          const texts = yield* eventually(
            `the hosted thread to answer its ${name} command`,
            toolTexts(brain, HOSTED),
            (found) => found.length > before
          );

          yield* idle(brain, HOSTED);

          return {
            ran: existsSync(file),
            refused: texts
              .slice(before)
              .some((text) => text.includes(READ_ONLY_REFUSAL)),
            mode: yield* mode,
          };
        });

        yield* answerEach(brain, (asked) =>
          asked.answers(BASH)
            ? textTurn("Noted.")
            : toolTurn([
                [
                  BASH,
                  {
                    command: `touch ${JSON.stringify(Option.getOrElse(asked.lastUserText, () => "nowhere"))}`,
                  },
                ],
              ])
        );
        yield* withApi(brain, older, (api) =>
          api.RequestLaunch(
            {
              threadId: HOSTED,
              projectId: SCRATCH_PROJECT_ID,
              lineage: Option.some({
                parentThreadId,
                rootThreadId: parentThreadId,
                relation: "subagent",
              }),
              launch: {
                title: Option.none(),
                model: Option.some(FAUX_MODEL),
                workspace: { _tag: "ScratchDir", path: Option.none() },
                modeCeiling: "full-access",
                permissions: { mode: "full-access", allow: [] },
                budget: NO_LIMIT_BUDGET,
              },
              initialPrompt: Option.none(),
              doneWhen: Option.none(),
              forkFrom: Option.none(),
            },
            { consistency: "strong" }
          )
        );
        yield* idle(brain, HOSTED);

        const fromDevice = yield* sendRetiredCommand(
          brain,
          phone.token,
          HOSTED,
          "plan"
        );
        const open = yield* tries("open");
        const planOn = yield* sendRetiredCommand(brain, older, HOSTED, "plan");

        yield* conversationReadOnly(brain, HOSTED);

        const planned = yield* tries("planned");
        const planOff = yield* sendRetiredCommand(
          brain,
          older,
          HOSTED,
          "default"
        );
        const left = yield* tries("left");

        yield* brain.stop;

        expect({
          linked: linked.status,
          deviceRefused: Exit.isFailure(fromDevice),
          open,
          planTaken: Exit.isSuccess(planOn),
          planned,
          defaultTaken: Exit.isSuccess(planOff),
          left,
        }).toStrictEqual({
          linked: 200,
          deviceRefused: true,
          open: { ran: true, refused: false, mode: "full-access" },
          planTaken: true,
          planned: { ran: false, refused: true, mode: "read-only" },
          defaultTaken: true,
          left: { ran: false, refused: true, mode: "read-only" },
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
