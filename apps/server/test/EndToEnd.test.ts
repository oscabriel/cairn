import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Approval, RequestApproval } from "@cairn/domain/aggregates/Approval";
import { ProposeWorkflow, Workflow } from "@cairn/domain/aggregates/Workflow";
import {
  AccountId,
  ApprovalId,
  BRAIN_KEY,
  BrainId,
  CriterionId,
  DeviceId,
  ProjectId,
  RunId,
  ThreadId,
  WorkflowId,
} from "@cairn/domain/Ids";
import { REPORT_TOOL, SUBAGENT_SPAWN_TOOL } from "@cairn/domain/SubagentTools";
import {
  BranchName,
  ModelSpec,
  NO_LIMIT_BUDGET,
  ScriptHash,
  Title,
} from "@cairn/domain/Types";
import type {
  ApprovalPayload,
  Permissions,
  LocalWorkspace,
} from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { durable } from "@cairn/harness/pi/Durable";
import { WRITE_FILE } from "@cairn/harness/tools/CodingTools";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Redacted,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";

import { peerToken } from "../src/auth/Tokens.ts";
import {
  BRAIN_FILE,
  ConfigError,
  EMPTY_PATCH,
  initBrainDataDir,
  resolveBrainConfig,
} from "../src/config/BrainConfig.ts";
import { BACKUP_KEEP, BACKUP_STORES } from "../src/ops/RollingBackup.ts";
import {
  answerEach,
  bearer,
  bootBrain,
  eventually,
  EVENTUALLY_LIMIT,
  FAUX_MODEL,
  freePort,
  handshake,
  openSocket,
  pairDevice,
  postJson,
  respond,
  send,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const PEER_MODEL = ModelSpec.make("faux/faux-peer");

const CHANGED_MODEL = ModelSpec.make("faux/faux-2:high");

const OPENROUTER_KEY = "sk-or-v1-e2e0123456789abcdef0123456789abcdef";

const platform = Layer.mergeAll(
  NodeServices.layer,
  SecureRandom.layerWebCrypto
);

const Ticket = Schema.Struct({ ticket: Schema.String });

const Connected = Schema.Struct({ accountId: AccountId });

const Probed = Schema.Struct({
  accountId: AccountId,
  health: Schema.String,
  models: Schema.Array(Schema.String),
  problem: Schema.NullOr(Schema.String),
});

const SHED_MODELS = ["shed-small", "shed-large"];

const fakeEndpoint = Effect.promise(async () => {
  const asked: Array<string | undefined> = [];
  const server = createServer((req, res) => {
    asked.push(req.headers.authorization);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: SHED_MODELS.map((id) => ({ id })) }));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  const port =
    address !== null && typeof address === "object" ? address.port : 0;

  return {
    asked,
    baseUrl: `http://127.0.0.1:${String(port)}/v1`,
    stop: Effect.promise(async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    }),
  };
});

const History = Schema.Struct({ items: Schema.Array(Schema.Unknown) });

const fullAccess: Permissions = { mode: "full-access", allow: [] };

const projectCheckout: LocalWorkspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

const git = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], { cwd, encoding: "utf-8" });

const gitRepo = (root: string) => {
  mkdirSync(root, { recursive: true });
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.email", "cairn@example.test"]);
  git(root, ["config", "user.name", "Cairn Test"]);
  writeFileSync(path.join(root, "README.md"), "e2e\n");
  git(root, ["add", "README.md"]);
  git(root, ["commit", "-q", "-m", "first"]);
};

const addProjectThread = (
  api: CairnClient,
  ids: { readonly projectId: ProjectId; readonly threadId: ThreadId },
  root: string,
  permissions: Permissions = fullAccess,
  model: Option.Option<ModelSpec> = Option.some(FAUX_MODEL)
) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("End to end"),
      root,
      isScratch: false,
    });
    yield* api.LaunchProjectThread(
      {
        threadId: ids.threadId,
        projectId: ids.projectId,
        launch: {
          title: Option.none(),
          model,
          workspace: projectCheckout,
          modeCeiling: "full-access",
          permissions,
          budget: NO_LIMIT_BUDGET,
        },
      },
      { consistency: "strong" }
    );
  });

const threadOf = (detail: ThreadDetail | null) =>
  detail !== null && detail.thread._tag === "Thread"
    ? Option.some(detail.thread)
    : Option.none();

const detailOf = (api: CairnClient, threadId: ThreadId) =>
  api.ThreadDetailView.get(threadId);

const settledWithSpend = (detail: ThreadDetail | null) =>
  Option.exists(
    threadOf(detail),
    (thread) =>
      thread.spent.tokens > 0 &&
      thread.run.activity !== "working" &&
      Option.isSome(thread.run.endedAt)
  );

const settled = (detail: ThreadDetail | null) =>
  Option.exists(
    threadOf(detail),
    (thread) =>
      thread.run.activity !== "working" &&
      thread.run.activity !== "preparing" &&
      Option.isSome(thread.run.endedAt)
  );

const requestApproval = (
  brain: Brain,
  approvalId: ApprovalId,
  threadId: ThreadId,
  payload: ApprovalPayload
) =>
  brain.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;

      yield* approvals.send(
        new RequestApproval({
          approvalId,
          threadId,
          parentThreadId: Option.none(),
          rootThreadId: threadId,
          origin: Option.none(),
          route: "user",
          payload,
        })
      );
    })
  );

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

interface StoredRow {
  readonly object: string;
  readonly key: string;
  readonly value: string;
  readonly at: number | null;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const REBUILT_SETTINGS_VIEW = "view:SettingsView#1";

const KEPT_SETTINGS_VIEW = "view:SettingsView";

const keptBeforeFavorites = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => keptBeforeFavorites(item));
  }

  if (value === REBUILT_SETTINGS_VIEW) {
    return KEPT_SETTINGS_VIEW;
  }

  if (value === "LastUsedModelRecorded") {
    return "AllowedOriginsUpdated";
  }

  if (!isRecord(value)) {
    return value;
  }

  if (value._tag === "LastUsedModelRecorded") {
    return { _tag: "AllowedOriginsUpdated", origins: [] };
  }

  const { lastUsedModel, favoriteModels, ...rest } = value;
  const namesNoModel = value.model === FAUX_MODEL;
  const kept = Object.fromEntries(
    Object.entries(
      favoriteModels === undefined
        ? value
        : { ...rest, defaultModel: lastUsedModel }
    )
      .filter(
        ([key]) => !(namesNoModel && key === "model" && "threadId" in value)
      )
      .map(([key, field]) => [
        key === REBUILT_SETTINGS_VIEW ? KEPT_SETTINGS_VIEW : key,
        namesNoModel && key === "model" ? null : keptBeforeFavorites(field),
      ])
  );

  return value._tag === "SettingsUpdated" && isRecord(kept.settings)
    ? { ...kept, settings: { ...kept.settings, defaultModel: FAUX_MODEL } }
    : kept;
};

const rewriteAsKeptBeforeFavorites = (file: string) => {
  const db = new DatabaseSync(file);
  const rows = db
    .prepare("SELECT object, key, value, at FROM alchemy_domain_objects")
    .all()
    .map((row): StoredRow => ({
      object: String(row.object),
      key: String(row.key),
      value: String(row.value),
      at: row.at === null ? null : Number(row.at),
    }));
  const insert = db.prepare(
    "INSERT INTO alchemy_domain_objects (object, key, value, at) VALUES (?, ?, ?, ?)"
  );

  db.exec("BEGIN");
  db.exec("DELETE FROM alchemy_domain_objects");
  for (const row of rows) {
    const value: unknown = JSON.parse(row.value);

    insert.run(
      row.object.replace(
        /^Cairn\.SettingsViewViewV1(?<run>Run)?\//u,
        "Cairn.SettingsViewView$<run>/"
      ),
      row.key.replace(/SettingsView%231$/u, "SettingsView"),
      JSON.stringify(keptBeforeFavorites(value)),
      row.at
    );
  }
  db.exec("COMMIT");
  db.close();
};

const KEYS_ADDED_FOR_BRIEFS: ReadonlyArray<string> = [
  "initialPrompt",
  "doneWhen",
  "autoWakes",
];

const keptBeforeBriefs = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(keptBeforeBriefs);
  }

  return isRecord(value)
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => !KEYS_ADDED_FOR_BRIEFS.includes(key))
          .map(([key, field]) => [key, keptBeforeBriefs(field)])
      )
    : value;
};

const rowsNamingBriefKeys = (file: string): number => {
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db.prepare("SELECT value FROM alchemy_domain_objects").all();

  db.close();

  return rows.filter((row) =>
    KEYS_ADDED_FOR_BRIEFS.some((key) => String(row.value).includes(`"${key}"`))
  ).length;
};

const rewriteAsKeptBeforeBriefs = (file: string) => {
  const db = new DatabaseSync(file);
  const rows = db
    .prepare("SELECT object, key, value FROM alchemy_domain_objects")
    .all();
  const update = db.prepare(
    "UPDATE alchemy_domain_objects SET value = ? WHERE object = ? AND key = ?"
  );

  db.exec("BEGIN");
  for (const row of rows) {
    update.run(
      JSON.stringify(keptBeforeBriefs(JSON.parse(String(row.value)))),
      String(row.object),
      String(row.key)
    );
  }
  db.exec("COMMIT");
  db.close();
};

const storedJson = (file: string, object: string, key: string): unknown => {
  const db = new DatabaseSync(file, { readOnly: true });
  const row = db
    .prepare(
      "SELECT value FROM alchemy_domain_objects WHERE object = ? AND key = ?"
    )
    .get(object, key);

  db.close();

  return row === undefined ? null : JSON.parse(String(row.value));
};

const modelFieldsOf = (settings: unknown) =>
  isRecord(settings)
    ? Object.keys(settings).filter(
        (key) => key.endsWith("Model") || key.endsWith("Models")
      )
    : [];

const stateOf = (stored: unknown) =>
  isRecord(stored) ? stored.state : undefined;

const phaseOf = (stored: unknown) =>
  isRecord(stored) ? stored.phase : undefined;

const viewSettingsOf = (stored: unknown) => {
  const state = stateOf(stored);

  return isRecord(state) ? state.settings : undefined;
};

const settingsEventTags = (file: string) =>
  [1, 2].map((seq) => {
    const stored = storedJson(
      file,
      "Cairn.SettingsAggregate/brain",
      `event:${String(seq).padStart(12, "0")}`
    );

    return isRecord(stored) && isRecord(stored.event)
      ? [
          stored.event._tag,
          isRecord(stored.event.settings)
            ? stored.event.settings.defaultModel
            : undefined,
        ]
      : null;
  });

const brief = (
  model: Option.Option<ModelSpec>,
  workspace: LocalWorkspace
): ApprovalPayload => ({
  _tag: "subagent_brief",
  title: Title.make("Investigate"),
  task: "Look into the repository",
  model,
  mode: "full-access",
  budget: NO_LIMIT_BUDGET,
  workspace,
});

const wsTicket = (brain: Brain, token: string) =>
  Effect.gen(function* () {
    const reply = yield* postJson(
      `${brain.server.baseUrl}/api/auth/ws-ticket`,
      {},
      bearer(token)
    );

    return (yield* Schema.decodeUnknownEffect(Ticket)(reply.body)).ticket;
  });

const transcriptUrl = (brain: Brain, threadId: ThreadId, ticket: string) =>
  `${brain.server.wsUrl}/api/threads/${threadId}/transcript?ticket=${ticket}`;

const historyText = (brain: Brain, token: string, threadId: ThreadId) =>
  Effect.gen(function* () {
    const reply = yield* send(
      `${brain.server.baseUrl}/api/threads/${threadId}/history`,
      { headers: bearer(token) }
    );
    const history = yield* Schema.decodeUnknownEffect(History)(reply.body);

    return { status: reply.status, text: JSON.stringify(history.items) };
  });

const occurrences = (text: string, needle: string): number =>
  text.split(needle).length - 1;

const whoami = (brain: Brain, headers: Record<string, string>) =>
  send(`${brain.server.baseUrl}/api/auth/whoami`, { headers }).pipe(
    Effect.map((reply) => reply.status)
  );

const keptIn = (where: string) =>
  BACKUP_STORES.map((store) => ({
    store,
    names: readdirSync(where)
      .filter((name) => name.startsWith(`${store}-daily-`))
      .toSorted(),
  }));

const statusIs =
  (status: string) =>
  (step: Option.Option<{ readonly workflow: { readonly status: string } }>) =>
    Option.exists(step, (found) => found.workflow.status === status);

describe("Cairn end to end", () => {
  it.live(
    "onboards a fresh data directory: pairs a device and connects a provider key without leaking it",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-onboard-");
        const dataDir = path.join(dir, "brain");
        const file = yield* initBrainDataDir({
          dataDir,
          patch: EMPTY_PATCH,
        }).pipe(Effect.provide(platform));
        const brain = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(brain, "Onboarding laptop");
        const connected = yield* postJson(
          `${brain.server.baseUrl}/api/providers/connect`,
          { provider: "openrouter", apiKey: OPENROUTER_KEY, probe: false },
          bearer(device.token)
        );
        const anonymousConnect = yield* postJson(
          `${brain.server.baseUrl}/api/providers/connect`,
          { provider: "openrouter", apiKey: OPENROUTER_KEY }
        );
        const { accountId } = yield* Schema.decodeUnknownEffect(Connected)(
          connected.body
        );
        const settings = yield* eventually(
          "the provider in SettingsView",
          withApi(brain, device.token, (api) =>
            api.SettingsView.get(BRAIN_KEY)
          ),
          (found) =>
            found !== null &&
            found.providers.some((line) => line.accountId === accountId)
        );
        const line = settings?.providers.find(
          (found) => found.accountId === accountId
        );
        const account =
          line !== undefined && line.account._tag !== "Absent"
            ? Option.some(line.account)
            : Option.none();
        const settingsText = JSON.stringify(settings);
        const vaulted = yield* brain.server.vault.provider(accountId);
        const stored = Option.flatMap(vaulted, (secret) =>
          secret._tag === "ApiKey"
            ? Option.some(Redacted.value(secret.key))
            : Option.none()
        );
        const vaultFile = readdirSync(dataDir).filter((name) =>
          name.includes("vault")
        );

        yield* brain.stop;

        expect({
          brainId: brain.server.brainId === file.brainId,
          brainFile: existsSync(path.join(dataDir, BRAIN_FILE)),
          connected: connected.status,
          anonymousConnect: anonymousConnect.status,
          connectedReply: JSON.stringify(connected.body).includes(
            OPENROUTER_KEY
          ),
          accountTag: Option.map(account, (found) => found._tag),
          keyPrefix: Option.flatMap(account, (found) =>
            "keyPrefix" in found ? found.keyPrefix : Option.none()
          ).pipe(
            Option.map(
              (prefix) =>
                prefix.length > 0 &&
                prefix.length < OPENROUTER_KEY.length &&
                OPENROUTER_KEY.startsWith(prefix)
            )
          ),
          secretInSettings: settingsText.includes(OPENROUTER_KEY),
          secretTailInSettings: settingsText.includes(
            OPENROUTER_KEY.slice(-12)
          ),
          vaultHoldsSecret: Option.contains(stored, OPENROUTER_KEY),
          vaultFiles: vaultFile.length > 0,
        }).toStrictEqual({
          brainId: true,
          brainFile: true,
          connected: 200,
          anonymousConnect: 401,
          connectedReply: false,
          accountTag: Option.some("Connected"),
          keyPrefix: Option.some(true),
          secretInSettings: false,
          secretTailInSettings: false,
          vaultHoldsSecret: true,
          vaultFiles: true,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "connects a provider that needs no key and refuses an empty key where one is required",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-keyless-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Keyless laptop");
        const bridge = yield* postJson(
          `${brain.server.baseUrl}/api/providers/connect`,
          { provider: "claude-bridge", apiKey: "" },
          bearer(device.token)
        );
        const keyed = yield* postJson(
          `${brain.server.baseUrl}/api/providers/connect`,
          { provider: "openrouter", apiKey: "" },
          bearer(device.token)
        );
        const { accountId } = yield* Schema.decodeUnknownEffect(Connected)(
          bridge.body
        );
        const settings = yield* eventually(
          "the bridge in SettingsView",
          withApi(brain, device.token, (api) =>
            api.SettingsView.get(BRAIN_KEY)
          ),
          (found) =>
            found !== null &&
            found.providers.some((line) => line.accountId === accountId)
        );
        const vaulted = yield* brain.server.vault.provider(accountId);

        yield* brain.stop;

        expect({
          bridge: bridge.status,
          keyed: keyed.status,
          accounts: settings?.providers.map((line) => line.account._tag),
          vaulted: Option.isSome(vaulted),
        }).toStrictEqual({
          bridge: 200,
          keyed: 400,
          accounts: ["Connected"],
          vaulted: false,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "connects an OpenAI-compatible endpoint with the models it lists, and asks again on refresh",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-endpoint-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Endpoint laptop");
        const endpoint = yield* fakeEndpoint;
        const decode = Schema.decodeUnknownEffect(Probed);
        const refresh = (accountId: string) =>
          postJson(
            `${brain.server.baseUrl}/api/providers/refresh`,
            { accountId },
            bearer(device.token)
          );
        const accountOf = (accountId: AccountId, health: string) =>
          eventually(
            `the endpoint to read ${health} in SettingsView`,
            withApi(brain, device.token, (api) =>
              api.SettingsView.get(BRAIN_KEY)
            ),
            (found) =>
              found !== null &&
              found.providers.some(
                (line) =>
                  line.accountId === accountId &&
                  line.account._tag === "Connected" &&
                  line.account.health === health
              )
          ).pipe(
            Effect.map((settings) =>
              (settings?.providers ?? []).flatMap((line) =>
                line.accountId === accountId &&
                line.account._tag === "Connected"
                  ? [line.account.availableModels]
                  : []
              )
            )
          );

        const connected = yield* postJson(
          `${brain.server.baseUrl}/api/providers/connect`,
          {
            provider: "openai-compatible",
            apiKey: "shed-key",
            baseUrl: endpoint.baseUrl,
            probe: true,
          },
          bearer(device.token)
        ).pipe(Effect.flatMap((reply) => decode(reply.body)));
        const listed = yield* accountOf(connected.accountId, "ok");
        const keyless = yield* postJson(
          `${brain.server.baseUrl}/api/providers/connect`,
          { provider: "openrouter", apiKey: OPENROUTER_KEY, probe: false },
          bearer(device.token)
        ).pipe(Effect.flatMap((reply) => decode(reply.body)));

        yield* accountOf(keyless.accountId, "unknown");

        const catalogRefresh = yield* refresh(keyless.accountId);

        yield* endpoint.stop;

        const silent = yield* refresh(connected.accountId).pipe(
          Effect.flatMap((reply) => decode(reply.body))
        );
        const kept = yield* accountOf(connected.accountId, "failing");
        const unknown = yield* refresh("acct-openai-compatible-none");

        yield* brain.stop;

        const specs = SHED_MODELS.map((id) => `openai-compatible/${id}`);

        expect({
          connected: [connected.health, connected.models, connected.problem],
          asked: endpoint.asked,
          listed,
          catalogRefresh: catalogRefresh.status,
          silent: [silent.health, silent.models, silent.problem],
          kept,
          unknown: unknown.status,
        }).toStrictEqual({
          connected: ["ok", specs, null],
          asked: ["Bearer shed-key"],
          listed: [specs],
          catalogRefresh: 400,
          silent: ["failing", specs, "unreachable"],
          kept: [specs],
          unknown: 404,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "starts a thread that names no model on the last used model, and refuses one on a brain that has none",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-last-used-");
        const first = {
          projectId: ProjectId.make("p-e2e-first"),
          threadId: ThreadId.make("t-e2e-first"),
        };
        const second = {
          projectId: ProjectId.make("p-e2e-second"),
          threadId: ThreadId.make("t-e2e-second"),
        };
        const firstRoot = path.join(dir, "first");
        const secondRoot = path.join(dir, "second");

        mkdirSync(firstRoot);
        mkdirSync(secondRoot);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Last used model laptop");

        const refused = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            const unnamed = yield* Effect.flip(
              addProjectThread(
                api,
                second,
                secondRoot,
                fullAccess,
                Option.none()
              )
            );

            yield* addProjectThread(api, first, firstRoot);
            yield* eventually(
              "the last used model in SettingsView",
              api.SettingsView.get(BRAIN_KEY),
              (found) =>
                found !== null &&
                Option.contains(found.settings.lastUsedModel, FAUX_MODEL)
            );
            yield* api.LaunchProjectThread(
              {
                threadId: second.threadId,
                projectId: second.projectId,
                launch: {
                  title: Option.none(),
                  model: Option.none(),
                  workspace: projectCheckout,
                  modeCeiling: "full-access",
                  permissions: fullAccess,
                  budget: NO_LIMIT_BUDGET,
                },
              },
              { consistency: "strong" }
            );
            yield* eventually(
              "the second thread to launch",
              detailOf(api, second.threadId),
              (detail) =>
                Option.exists(threadOf(detail), (thread) => thread.launched)
            );

            return unnamed;
          })
        );
        yield* harnessIdle(brain, second.threadId);
        yield* respond(brain, [textTurn("An answer on the last used model.")]);

        const asked = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${second.threadId}/messages`,
          { text: "Say hello." },
          bearer(device.token)
        );
        const settledDetail = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the turn to settle with spend",
            detailOf(api, second.threadId),
            settledWithSpend
          )
        );
        const thread = Option.getOrThrow(threadOf(settledDetail));

        yield* brain.stop;

        expect({
          refused: refused._tag,
          asked: asked.status,
          activity: thread.run.activity,
          model: thread.model,
        }).toStrictEqual({
          refused: "ModelRequired",
          asked: 202,
          activity: "idle",
          model: Option.some(FAUX_MODEL),
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "reads a store kept with a default model as one with that last used model, and keeps its threads running",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-kept-default-");
        const dataDir = path.join(dir, "brain");
        const domainFile = path.join(dataDir, "domain.sqlite");
        const kept = {
          projectId: ProjectId.make("p-e2e-kept"),
          threadId: ThreadId.make("t-e2e-kept"),
        };
        const fresh = {
          projectId: ProjectId.make("p-e2e-fresh"),
          threadId: ThreadId.make("t-e2e-fresh"),
        };
        const keptRoot = path.join(dir, "kept");
        const freshRoot = path.join(dir, "fresh");

        mkdirSync(keptRoot);
        mkdirSync(freshRoot);

        const before = yield* bootBrain({ dataDir });
        const pairedBefore = yield* pairDevice(before, "Kept store laptop");

        yield* withApi(before, pairedBefore.token, (api) =>
          Effect.gen(function* () {
            yield* addProjectThread(api, kept, keptRoot);
            yield* eventually(
              "the kept thread to launch",
              detailOf(api, kept.threadId),
              (detail) =>
                Option.exists(threadOf(detail), (thread) => thread.launched)
            );
            yield* eventually(
              "the launch to reach SettingsView",
              api.SettingsView.get(BRAIN_KEY),
              (found) =>
                found !== null &&
                Option.contains(found.settings.lastUsedModel, FAUX_MODEL)
            );
          })
        );
        yield* harnessIdle(before, kept.threadId);
        yield* before.stop;

        rewriteAsKeptBeforeFavorites(domainFile);

        const keptBefore = {
          settings: modelFieldsOf(
            stateOf(
              storedJson(domainFile, "Cairn.SettingsAggregate/brain", "meta")
            )
          ),
          view: modelFieldsOf(
            viewSettingsOf(
              storedJson(domainFile, "Cairn.SettingsViewView/brain", "snapshot")
            )
          ),
          events: settingsEventTags(domainFile),
        };

        const brain = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(brain, "Kept store phone");
        const read = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            const settings = yield* eventually(
              "the rebuilt SettingsView",
              api.SettingsView.get(BRAIN_KEY),
              (found) => found !== null
            );
            const keptDetail = yield* detailOf(api, kept.threadId);

            yield* addProjectThread(
              api,
              fresh,
              freshRoot,
              fullAccess,
              Option.none()
            );
            const freshDetail = yield* eventually(
              "the thread that names no model to launch",
              detailOf(api, fresh.threadId),
              (detail) =>
                Option.exists(threadOf(detail), (thread) => thread.launched)
            );

            return { settings, keptDetail, freshDetail };
          })
        );
        yield* harnessIdle(brain, kept.threadId);
        yield* harnessIdle(brain, fresh.threadId);
        yield* respond(brain, [
          textTurn("The kept thread still answers."),
          textTurn("The fresh thread answers on the kept default."),
        ]);

        const askedKept = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${kept.threadId}/messages`,
          { text: "Are you still there?" },
          bearer(device.token)
        );
        const askedFresh = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${fresh.threadId}/messages`,
          { text: "Say hello." },
          bearer(device.token)
        );
        const turns = yield* withApi(brain, device.token, (api) =>
          Effect.all([
            eventually(
              "the kept thread's turn to settle",
              detailOf(api, kept.threadId),
              settledWithSpend
            ),
            eventually(
              "the fresh thread's turn to settle",
              detailOf(api, fresh.threadId),
              settledWithSpend
            ),
          ])
        );

        yield* brain.stop;

        expect({
          keptBefore,
          lastUsedModel: read.settings?.settings.lastUsedModel,
          favoriteModels: read.settings?.settings.favoriteModels,
          rebuilt: phaseOf(
            storedJson(
              domainFile,
              "Cairn.SettingsViewViewV1Run/~run",
              "run:view%3ASettingsView%231"
            )
          ),
          keptModel: Option.map(
            threadOf(read.keptDetail),
            (thread) => thread.model
          ),
          freshModel: Option.map(
            threadOf(read.freshDetail),
            (thread) => thread.model
          ),
          asked: [askedKept.status, askedFresh.status],
          settled: turns.map((detail) =>
            Option.map(threadOf(detail), (thread) => thread.run.activity)
          ),
        }).toStrictEqual({
          keptBefore: {
            settings: ["titleModel", "judgeModel", "defaultModel"],
            view: ["titleModel", "judgeModel", "defaultModel"],
            events: [
              ["SettingsUpdated", FAUX_MODEL],
              ["AllowedOriginsUpdated", undefined],
            ],
          },
          lastUsedModel: Option.some(FAUX_MODEL),
          favoriteModels: [],
          rebuilt: "complete",
          keptModel: Option.some(Option.none()),
          freshModel: Option.some(Option.some(FAUX_MODEL)),
          asked: [202, 202],
          settled: [Option.some("idle"), Option.some("idle")],
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "refuses a message to a conversation with no model and admits nothing",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-no-model-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-no-model"),
          threadId: ThreadId.make("t-e2e-no-model"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "No model laptop");

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* addProjectThread(api, ids, root);
            yield* eventually(
              "the thread to launch",
              detailOf(api, ids.threadId),
              (detail) =>
                Option.exists(threadOf(detail), (thread) => thread.launched)
            );
          })
        );
        yield* harnessIdle(brain, ids.threadId);

        const conversationId = yield* brain.pi.conversationOf(ids.threadId);

        yield* durable("clear-model", async (context) => {
          const handle = await brain.pi.harness.conversation(
            conversationId,
            context
          );

          await handle?.configure(
            { model: null, thinkingLevel: null },
            context
          );
        });

        const asked = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
          { text: "Say hello." },
          bearer(device.token)
        );
        const inspection = yield* brain.pi.inspect;

        yield* brain.stop;

        expect({
          status: asked.status,
          body: asked.body,
          submissions: inspection.submissions.length,
        }).toMatchObject({
          status: 409,
          body: { code: "no_model_configured" },
          submissions: 0,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "stars and unstars a favorite model for every device to see",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-favorites-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Favorites laptop");

        const seen = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.SetFavoriteModel({ model: FAUX_MODEL, favorite: true });
            yield* api
              .SetFavoriteModel({
                model: CHANGED_MODEL,
                favorite: true,
              })
              .pipe(Effect.flip);
            const starred = yield* eventually(
              "the favorite in SettingsView",
              api.SettingsView.get(BRAIN_KEY),
              (found) =>
                found !== null && found.settings.favoriteModels.length === 1
            );

            yield* api.SetFavoriteModel({ model: FAUX_MODEL, favorite: false });
            const unstarred = yield* eventually(
              "no favorite in SettingsView",
              api.SettingsView.get(BRAIN_KEY),
              (found) =>
                found !== null && found.settings.favoriteModels.length === 0
            );

            return [
              starred?.settings.favoriteModels,
              unstarred?.settings.favoriteModels,
            ];
          })
        );

        yield* brain.stop;

        expect(seen).toStrictEqual([[FAUX_MODEL], []]);
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "changes a started thread's model and runs its next turn on that model and thinking level",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-model-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-model"),
          threadId: ThreadId.make("t-e2e-model"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({
          dataDir: path.join(dir, "brain"),
          fauxModels: ["faux-1", "faux-2"],
        });
        const device = yield* pairDevice(brain, "Model laptop");

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* addProjectThread(api, ids, root);

            return yield* eventually(
              "the thread to launch",
              detailOf(api, ids.threadId),
              (detail) =>
                Option.exists(threadOf(detail), (thread) => thread.launched)
            );
          })
        );
        yield* harnessIdle(brain, ids.threadId);

        const asked: Array<ReadonlyArray<string | undefined>> = [];

        Option.map(brain.faux, (handle) => {
          handle.setResponses([
            (_context, options, _state, model) => {
              asked.push([model.id, options?.reasoning]);

              return textTurn("Answered on the changed model.");
            },
          ]);
        });
        yield* withApi(brain, device.token, (api) =>
          api.SetModel({ threadId: ids.threadId, model: CHANGED_MODEL })
        );

        const conversationId = yield* brain.pi.conversationOf(ids.threadId);

        yield* eventually(
          "the conversation to take the changed model",
          durable("agent", async (context) => {
            const handle = await brain.pi.harness.conversation(
              conversationId,
              context
            );
            const agent = await handle?.agent(context);

            return agent?.model?.modelId;
          }),
          (modelId) => modelId === "faux-2"
        );

        const sent = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
          { text: "Which model are you?" },
          bearer(device.token)
        );
        const answered = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the turn on the changed model to settle with spend",
            detailOf(api, ids.threadId),
            settledWithSpend
          )
        );

        yield* brain.stop;

        expect({
          sent: sent.status,
          model: Option.flatMap(threadOf(answered), (thread) => thread.model),
          asked,
        }).toStrictEqual({
          sent: 202,
          model: Option.some(CHANGED_MODEL),
          asked: [["faux-2", "high"]],
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "runs real Pi turns on a project thread, records spend and streams the transcript",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-turns-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-turns"),
          threadId: ThreadId.make("t-e2e-turns"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Turns laptop");

        const launched = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* addProjectThread(api, ids, root);

            return yield* eventually(
              "the thread to launch",
              detailOf(api, ids.threadId),
              (detail) =>
                Option.exists(threadOf(detail), (thread) => thread.launched)
            );
          })
        );
        const launchThread = Option.getOrThrow(threadOf(launched));

        yield* harnessIdle(brain, ids.threadId);

        yield* respond(brain, [
          textTurn("First answer from the faux model."),
          textTurn("Second answer from the faux model."),
        ]);

        const asked = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
          { text: "Say hello." },
          bearer(device.token)
        );
        const first = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the first turn to settle with spend",
            detailOf(api, ids.threadId),
            settledWithSpend
          )
        );
        const firstThread = Option.getOrThrow(threadOf(first));
        const message = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
          { text: "Tell me more." },
          bearer(device.token)
        );
        const second = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the second run to settle with more spend",
            detailOf(api, ids.threadId),
            (detail) =>
              Option.exists(
                threadOf(detail),
                (thread) =>
                  thread.spent.tokens > firstThread.spent.tokens &&
                  Option.exists(
                    thread.run.runId,
                    (runId) => !Option.contains(firstThread.run.runId, runId)
                  ) &&
                  thread.run.activity !== "working"
              )
          )
        );
        const secondThread = Option.getOrThrow(threadOf(second));
        const usage = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the usage page to show the thread's spend",
            api.UsagePageView.get(BRAIN_KEY),
            (page) =>
              page !== null &&
              page.threads.some(
                (line) =>
                  line.threadId === ids.threadId &&
                  line.spent.tokens === secondThread.spent.tokens
              )
          )
        );
        const history = yield* historyText(brain, device.token, ids.threadId);
        const anonymousHistory = yield* send(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/history`
        );
        const ticket = yield* wsTicket(brain, device.token);
        const streamed = yield* Effect.scoped(
          Effect.gen(function* () {
            const opened = yield* openSocket(
              transcriptUrl(brain, ids.threadId, ticket)
            );

            if (opened._tag !== "Open") {
              return "";
            }

            const collected: Array<string> = [];

            return yield* eventually(
              "the transcript socket to stream both answers",
              Effect.map(Queue.takeAll(opened.socket.messages), (batch) =>
                batch.join("\n")
              ).pipe(
                Effect.flatMap((batch) =>
                  Effect.sync(() => {
                    collected.push(batch);

                    return collected.join("\n");
                  })
                )
              ),
              (text) =>
                text.includes("First answer") && text.includes("Second answer")
            );
          })
        );
        const reused = yield* handshake(
          transcriptUrl(brain, ids.threadId, ticket)
        );
        const ledger = usage?.ledger.find(
          (total) => total.basis === "unpriced"
        );

        yield* brain.stop;

        expect({
          launched: launchThread.launched,
          asked: asked.status,
          firstRun: Option.isSome(firstThread.run.runId),
          firstOutcome: firstThread.run.activity,
          firstSpend: firstThread.spent.tokens > 0,
          message: message.status,
          secondSpend: secondThread.spent.tokens > firstThread.spent.tokens,
          ledgerTokens: ledger?.tokens === secondThread.spent.tokens,
          ledgerUnpriced: ledger?.unpricedTokens === secondThread.spent.tokens,
          history: history.status,
          historyFirst: history.text.includes("First answer"),
          historySecond: history.text.includes("Second answer"),
          historyAsked: history.text.includes("Tell me more."),
          anonymousHistory: anonymousHistory.status,
          streamed: streamed.includes("Second answer"),
          reusedTicket: reused,
        }).toStrictEqual({
          launched: true,
          asked: 202,
          firstRun: true,
          firstOutcome: "idle",
          firstSpend: true,
          message: 202,
          secondSpend: true,
          ledgerTokens: true,
          ledgerUnpriced: true,
          history: 200,
          historyFirst: true,
          historySecond: true,
          historyAsked: true,
          anonymousHistory: 401,
          streamed: true,
          reusedTicket: 401,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "steers an idle thread into a turn and serves transcript images only to a device",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-steer-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-steer"),
          threadId: ThreadId.make("t-e2e-steer"),
        };

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Steer laptop");

        yield* withApi(brain, device.token, (api) =>
          addProjectThread(api, ids, root)
        );
        yield* harnessIdle(brain, ids.threadId);
        yield* respond(brain, [textTurn("Steered into the north bed.")]);

        const steered = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
          { text: "Use the north bed.", mode: "steer" },
          bearer(device.token)
        );
        const badMode = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
          { text: "Use the north bed.", mode: "shout" },
          bearer(device.token)
        );

        yield* withApi(brain, device.token, (api) =>
          eventually(
            "the steered turn to settle with spend",
            detailOf(api, ids.threadId),
            settledWithSpend
          )
        );

        const history = yield* historyText(brain, device.token, ids.threadId);
        const imageUrl = `${brain.server.baseUrl}/api/threads/${ids.threadId}/entries/1/images/0`;
        const anonymousImage = yield* send(imageUrl);
        const missingImage = yield* send(imageUrl, {
          headers: bearer(device.token),
        });
        const badIndex = yield* send(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/entries/1/images/x`,
          { headers: bearer(device.token) }
        );

        yield* brain.stop;

        expect({
          steered: steered.status,
          badMode: badMode.status,
          answered: history.text.includes("Steered into the north bed."),
          asked: history.text.includes("Use the north bed."),
          anonymousImage: anonymousImage.status,
          missingImage: missingImage.status,
          badIndex: badIndex.status,
        }).toStrictEqual({
          steered: 202,
          badMode: 400,
          answered: true,
          asked: true,
          anonymousImage: 401,
          missingImage: 404,
          badIndex: 404,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "parks a subagent's gated write until a paired client accepts it for the subagent, then runs it once",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-approval-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-approval"),
          threadId: ThreadId.make("t-e2e-approval"),
        };
        const gated = path.join(root, "gated.txt");
        const again = path.join(root, "again.txt");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Approvals phone");

        yield* withApi(brain, device.token, (api) =>
          addProjectThread(api, ids, root)
        );
        yield* harnessIdle(brain, ids.threadId);
        yield* answerEach(brain, (asked) => {
          if (!asked.offers(REPORT_TOOL)) {
            return Option.contains(asked.lastUserText, "Write the gated file.")
              ? toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    {
                      title: "Gated writer",
                      task: "Write the gated file.",
                      mode: "approval-required",
                    },
                  ],
                ])
              : textTurn("Noted.");
          }

          if (asked.answers(WRITE_FILE)) {
            return textTurn("Wrote the file.");
          }

          if (Option.contains(asked.lastUserText, "Write the second file.")) {
            return toolTurn([
              [WRITE_FILE, { path: "again.txt", content: "twice" }],
            ]);
          }

          return toolTurn([
            [WRITE_FILE, { path: "gated.txt", content: "once" }],
          ]);
        });

        const asked = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
          { text: "Write the gated file." },
          bearer(device.token)
        );
        const child = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the project thread to start a subagent",
            detailOf(api, ids.threadId).pipe(
              Effect.map((detail) =>
                Option.fromUndefinedOr(detail?.children[0]?.threadId)
              )
            ),
            Option.isSome
          )
        ).pipe(Effect.map(Option.getOrThrow));
        const parked = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the tool approval to be requested",
            detailOf(api, child),
            (detail) =>
              detail !== null &&
              detail.approvals.some(
                (line) =>
                  line.approval.payload._tag === "tool_gate" &&
                  line.approval.status === "pending"
              )
          )
        );
        const request = parked?.approvals.find(
          (line) => line.approval.payload._tag === "tool_gate"
        );
        const writtenBeforeAnswer = existsSync(gated);
        const approvalId = Option.getOrThrow(
          Option.fromUndefinedOr(request?.approvalId)
        );

        const answered = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AnswerToolApproval(
              {
                approvalId,
                threadId: child,
                decision: "accept_for_thread",
                note: Option.none(),
                decider: Option.none(),
              },
              { consistency: "strong" }
            );

            return yield* eventually(
              "the parked write to run and its turn to settle",
              detailOf(api, child),
              (detail) =>
                existsSync(gated) &&
                settled(detail) &&
                Option.exists(
                  threadOf(detail),
                  (thread) => thread.permissions.allow.length > 0
                )
            );
          })
        );
        const answeredThread = Option.getOrThrow(threadOf(answered));
        const second = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${child}/messages`,
          { text: "Write the second file." },
          bearer(device.token)
        );
        const after = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the second write to run without a new approval",
            detailOf(api, child),
            (detail) =>
              existsSync(again) &&
              settled(detail) &&
              Option.exists(threadOf(detail), (thread) =>
                Option.exists(
                  thread.run.runId,
                  (runId) => !Option.contains(answeredThread.run.runId, runId)
                )
              )
          )
        );
        const history = yield* historyText(brain, device.token, child);

        yield* brain.stop;

        expect({
          asked: asked.status,
          toolName:
            request?.approval.payload._tag === "tool_gate"
              ? request.approval.payload.toolName
              : null,
          writtenBeforeAnswer,
          gated: readFileSync(gated, "utf-8"),
          allowed: answeredThread.permissions.allow,
          second: second.status,
          again: readFileSync(again, "utf-8"),
          approvals: after?.approvals.length,
          answeredStatus: after?.approvals.map((line) => line.approval.status),
          gatedWrites: occurrences(history.text, "to gated.txt"),
        }).toStrictEqual({
          asked: 202,
          toolName: WRITE_FILE,
          writtenBeforeAnswer: false,
          gated: "once",
          allowed: [WRITE_FILE],
          second: 202,
          again: "twice",
          approvals: 1,
          answeredStatus: ["answered"],
          gatedWrites: 1,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "backs up every SQLite store of a live brain, copies them off-box and keeps the newest three",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-backup-");
        const dataDir = path.join(dir, "brain");
        const offBox = path.join(dir, "off-box");
        const backups = path.join(dataDir, "backups");
        const stale = [
          "20200101T000000Z",
          "20200102T000000Z",
          "20200103T000000Z",
        ];

        mkdirSync(backups, { recursive: true });
        mkdirSync(offBox, { recursive: true });

        for (const store of BACKUP_STORES) {
          for (const stamp of stale) {
            writeFileSync(
              path.join(backups, `${store}-daily-${stamp}.sqlite`),
              "stale"
            );
            writeFileSync(
              path.join(offBox, `${store}-daily-${stamp}.sqlite`),
              "stale"
            );
          }
        }

        const brain = yield* bootBrain({
          dataDir,
          patch: { backupCopyDir: Option.some(offBox) },
        });
        const device = yield* pairDevice(brain, "Backup laptop");

        yield* withApi(brain, device.token, (api) =>
          api.AddProject({
            projectId: ProjectId.make("p-e2e-backup"),
            title: Title.make("Backed up"),
            root: dir,
            isScratch: false,
          })
        );

        const report = yield* brain.server.backupNow;
        const written = report.stores.flatMap((entry) =>
          Option.toArray(entry.file)
        );
        const checks = written.map((file) => {
          const db = new DatabaseSync(file, { readOnly: true });
          const integrity = db.prepare("PRAGMA integrity_check").get();
          const tables = db
            .prepare("SELECT count(*) AS count FROM sqlite_master")
            .get();

          db.close();

          return {
            store: path.basename(file).split("-daily-")[0],
            integrity: integrity?.integrity_check,
            hasTables: Number(tables?.count) > 0,
            copied: existsSync(path.join(offBox, path.basename(file))),
          };
        });
        const writtenName = (store: string) =>
          written
            .map((file) => path.basename(file))
            .find((name) => name.startsWith(`${store}-daily-`));
        const keptHere = keptIn(backups);
        const keptOffBox = keptIn(offBox);

        yield* brain.stop;

        expect({
          statuses: report.stores.map((entry) => [entry.store, entry.status]),
          checks,
          keptHere: keptHere.map((entry) => [
            entry.store,
            entry.names.length,
            entry.names.some((name) => name.includes(stale[0] ?? "")),
            entry.names.at(-1) === writtenName(entry.store),
          ]),
          keptOffBox: keptOffBox.map((entry) => [
            entry.store,
            entry.names.length,
            entry.names.some((name) => name.includes(stale[0] ?? "")),
          ]),
        }).toStrictEqual({
          statuses: [
            ["domain", "written"],
            ["workflows", "written"],
            ["brain", "written"],
          ],
          checks: [
            { store: "domain", integrity: "ok", hasTables: true, copied: true },
            {
              store: "workflows",
              integrity: "ok",
              hasTables: true,
              copied: true,
            },
            { store: "brain", integrity: "ok", hasTables: true, copied: true },
          ],
          keptHere: BACKUP_STORES.map((store) => [
            store,
            BACKUP_KEEP,
            false,
            true,
          ]),
          keptOffBox: BACKUP_STORES.map((store) => [store, BACKUP_KEEP, false]),
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "reads threads and a subagent kept before briefs and the wake guard, and keeps them running",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-kept-briefs-");
        const repo = path.join(dir, "repo");
        const dataDir = path.join(dir, "brain");
        const domainFile = path.join(dataDir, "domain.sqlite");
        const ids = {
          projectId: ProjectId.make("p-e2e-kept-briefs"),
          threadId: ThreadId.make("t-e2e-kept-parent"),
        };
        const child = ThreadId.make("t-e2e-kept-child");
        const keptBrief = ApprovalId.make("brief-e2e-kept");
        const settlementsFor = (
          entries: ReadonlyArray<{
            readonly kind: string;
            readonly data?: unknown;
          }>
        ) =>
          entries.filter(
            (entry) =>
              entry.kind === NOTE_ENTRY_KIND &&
              JSON.stringify(entry.data).includes(child)
          ).length;

        gitRepo(repo);

        const before = yield* bootBrain({ dataDir });
        const pairedBefore = yield* pairDevice(before, "Kept briefs laptop");

        yield* withApi(before, pairedBefore.token, (api) =>
          addProjectThread(api, ids, repo)
        );
        yield* harnessIdle(before, ids.threadId);
        yield* requestApproval(
          before,
          keptBrief,
          ids.threadId,
          brief(Option.none(), { _tag: "ScratchDir", path: Option.none() })
        );
        yield* respond(
          before,
          ["brief turn", "settlement note"].map(() =>
            textTurn("The kept subagent looked into it.")
          )
        );
        yield* withApi(before, pairedBefore.token, (api) =>
          Effect.gen(function* () {
            yield* api.ApproveAndReserveSubagent(
              {
                approvalId: keptBrief,
                parentThreadId: ids.threadId,
                childThreadId: child,
                note: Option.none(),
                budget: Option.none(),
                decider: Option.none(),
              },
              { consistency: "strong" }
            );
            yield* eventually(
              "the kept subagent's brief turn to settle",
              detailOf(api, child),
              settledWithSpend
            );
          })
        );
        yield* eventually(
          "the kept settlement note to reach the parent",
          before.pi.readEntries(ids.threadId),
          (entries) => settlementsFor(entries) >= 1
        );
        yield* harnessIdle(before, child);
        yield* harnessIdle(before, ids.threadId);
        yield* before.stop;

        const namingBefore = rowsNamingBriefKeys(domainFile);

        rewriteAsKeptBeforeBriefs(domainFile);

        const namingAfter = rowsNamingBriefKeys(domainFile);
        const brain = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(brain, "Kept briefs phone");

        yield* harnessIdle(brain, ids.threadId);
        yield* harnessIdle(brain, child);
        yield* respond(
          brain,
          ["parent turn", "child turn", "settlement note"].map(() =>
            textTurn("Still here after the upgrade.")
          )
        );

        const asked = yield* Effect.all([
          postJson(
            `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
            { text: "Are you still there?" },
            bearer(device.token)
          ),
          postJson(
            `${brain.server.baseUrl}/api/threads/${child}/messages`,
            { text: "Check once more." },
            bearer(device.token)
          ),
        ]);
        const notes = yield* eventually(
          "the second settlement note to reach the kept parent",
          brain.pi.readEntries(ids.threadId),
          (entries) => settlementsFor(entries) >= 2
        );
        const details = yield* withApi(brain, device.token, (api) =>
          Effect.all([
            eventually(
              "the kept parent to settle",
              detailOf(api, ids.threadId),
              settled
            ),
            eventually(
              "the kept child to settle",
              detailOf(api, child),
              settled
            ),
          ])
        );

        yield* brain.stop;

        expect({
          namingBefore: namingBefore > 0,
          namingAfter,
          asked: asked.map((reply) => reply.status),
          settlements: settlementsFor(notes),
          activity: details.map((detail) =>
            Option.map(threadOf(detail), (thread) => thread.run.activity)
          ),
        }).toStrictEqual({
          namingBefore: true,
          namingAfter: 0,
          asked: [202, 202],
          settlements: 2,
          activity: [Option.some("idle"), Option.some("idle")],
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "launches an approved subagent in a git worktree, runs its turn and settles it back to the parent",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-subagent-");
        const repo = path.join(dir, "repo");
        const dataDir = path.join(dir, "brain");
        const ids = {
          projectId: ProjectId.make("p-e2e-subagent"),
          threadId: ThreadId.make("t-e2e-parent"),
        };
        const child = ThreadId.make("t-e2e-child");
        const sibling = ThreadId.make("t-e2e-sibling");
        const firstBrief = ApprovalId.make("brief-e2e-first");
        const secondBrief = ApprovalId.make("brief-e2e-second");
        const worktree: LocalWorkspace = {
          _tag: "GitWorktree",
          baseRef: BranchName.make("main"),
          branch: Option.none(),
          path: Option.none(),
        };

        gitRepo(repo);

        const brain = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(brain, "Subagent laptop");

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.ConfigureCapacity({ maxSlots: 1 });
            yield* addProjectThread(api, ids, repo);
          })
        );
        yield* harnessIdle(brain, ids.threadId);
        yield* requestApproval(
          brain,
          firstBrief,
          ids.threadId,
          brief(Option.none(), worktree)
        );
        yield* respond(
          brain,
          [
            "brief turn",
            "brief settlement note",
            "subagent turn",
            "settlement note",
          ].map(() => textTurn("The subagent looked into it."))
        );

        const launched = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.ApproveAndReserveSubagent(
              {
                approvalId: firstBrief,
                parentThreadId: ids.threadId,
                childThreadId: child,
                note: Option.none(),
                budget: Option.none(),
                decider: Option.none(),
              },
              { consistency: "strong" }
            );

            return yield* eventually(
              "the subagent to launch in its worktree",
              detailOf(api, child),
              (detail) =>
                Option.exists(threadOf(detail), (thread) => thread.launched)
            );
          })
        );
        const launchedChild = Option.getOrThrow(threadOf(launched));
        const briefRun = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the brief's own turn to settle with spend",
            detailOf(api, child),
            settledWithSpend
          )
        );
        const briefRunId = Option.flatMap(
          threadOf(briefRun),
          (thread) => thread.run.runId
        );

        yield* harnessIdle(brain, child);

        const asked = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${child}/messages`,
          { text: "Report what you found." },
          bearer(device.token)
        );
        const ran = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the subagent's second turn to settle with spend",
            detailOf(api, child),
            (detail) =>
              settledWithSpend(detail) &&
              Option.exists(
                threadOf(detail),
                (thread) =>
                  Option.getOrNull(thread.run.runId) !==
                  Option.getOrNull(briefRunId)
              )
          )
        );
        const ranChild = Option.getOrThrow(threadOf(ran));

        const notes = yield* eventually(
          "both settlement notes to reach the parent",
          brain.pi.readEntries(ids.threadId),
          (entries) =>
            entries.filter(
              (entry) =>
                entry.kind === NOTE_ENTRY_KIND &&
                JSON.stringify(entry.data).includes(child)
            ).length >= 2
        );
        const parent = yield* withApi(brain, device.token, (api) =>
          detailOf(api, ids.threadId)
        );

        yield* requestApproval(
          brain,
          secondBrief,
          ids.threadId,
          brief(Option.none(), {
            _tag: "ScratchDir",
            path: Option.none(),
          })
        );

        const sibling_ = yield* withApi(brain, device.token, (api) =>
          api
            .ApproveAndReserveSubagent(
              {
                approvalId: secondBrief,
                parentThreadId: ids.threadId,
                childThreadId: sibling,
                note: Option.none(),
                budget: Option.none(),
                decider: Option.none(),
              },
              { consistency: "strong" }
            )
            .pipe(Effect.exit)
        );
        const worktreePath = path.join(dataDir, "worktrees", child);
        const worktrees = git(repo, ["worktree", "list", "--porcelain"]);
        const childEntries = yield* brain.pi.readEntries(child);

        yield* brain.stop;

        expect({
          workspace: launchedChild.workspace._tag,
          lineage: Option.map(launchedChild.lineage, (line) => [
            line.parentThreadId,
            line.relation,
          ]),
          worktree: existsSync(path.join(worktreePath, "README.md")),
          registered: worktrees.includes(worktreePath),
          asked: asked.status,
          outcome: ranChild.run.activity,
          spent: ranChild.spent.tokens > 0,
          childListed:
            parent?.children.some((line) => line.threadId === child) ?? false,
          notes: notes.filter((entry) => entry.kind === NOTE_ENTRY_KIND).length,
          slotFreed: Exit.isSuccess(sibling_),
          briefSeen: occurrences(
            JSON.stringify(childEntries),
            "Look into the repository"
          ),
        }).toStrictEqual({
          workspace: "GitWorktree",
          lineage: Option.some([ids.threadId, "subagent"]),
          worktree: true,
          registered: true,
          asked: 202,
          outcome: "idle",
          spent: true,
          childListed: true,
          notes: 2,
          slotFreed: true,
          briefSeen: 1,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "delegates a subagent to a linked peer brain, settles it back and forwards read only and a stop",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-peers-");
        const root = path.join(dir, "project");
        const port = yield* freePort;
        const ids = {
          projectId: ProjectId.make("p-e2e-peers"),
          threadId: ThreadId.make("t-e2e-delegator"),
        };
        const child = ThreadId.make("t-e2e-delegated");
        const briefId = ApprovalId.make("brief-e2e-peer");

        mkdirSync(root);

        const a = yield* bootBrain({
          dataDir: path.join(dir, "a"),
          patch: {
            port: Option.some(port),
            publicUrl: Option.some(`http://127.0.0.1:${String(port)}`),
          },
        });
        const b = yield* bootBrain({
          dataDir: path.join(dir, "b"),
          fauxModels: ["faux-1", "faux-peer"],
        });
        const deviceA = yield* pairDevice(a, "Delegating laptop");
        const deviceB = yield* pairDevice(b, "Peer laptop");
        const code = yield* b.server.authGate.issuePairingCode();
        const linked = yield* postJson(
          `${a.server.baseUrl}/api/peers/link`,
          { baseUrl: b.server.baseUrl, pairingCode: code.code },
          bearer(deviceA.token)
        );

        yield* withApi(a, deviceA.token, (api) =>
          addProjectThread(api, ids, root)
        );
        yield* harnessIdle(a, ids.threadId);
        yield* requestApproval(
          a,
          briefId,
          ids.threadId,
          brief(Option.some(PEER_MODEL), {
            _tag: "ScratchDir",
            path: Option.none(),
          })
        );
        yield* withApi(a, deviceA.token, (api) =>
          api.ApproveAndReserveSubagent(
            {
              approvalId: briefId,
              parentThreadId: ids.threadId,
              childThreadId: child,
              note: Option.none(),
              budget: Option.none(),
              decider: Option.none(),
            },
            { consistency: "strong" }
          )
        );

        const remote = yield* withApi(b, deviceB.token, (api) =>
          eventually(
            "the delegated thread to launch on the peer",
            detailOf(api, child),
            (detail) =>
              Option.exists(threadOf(detail), (thread) => thread.launched)
          )
        );
        const remoteThread = Option.getOrThrow(threadOf(remote));

        yield* harnessIdle(b, child);

        const notes = yield* eventually(
          "the peer's settlement to reach the delegating parent",
          a.pi.readEntries(ids.threadId),
          (entries) =>
            entries.some(
              (entry) =>
                entry.kind === NOTE_ENTRY_KIND &&
                JSON.stringify(entry.data).includes(child)
            )
        );

        yield* withApi(a, deviceA.token, (api) =>
          api.SetPermissions(
            { threadId: child, permissions: { mode: "read-only", allow: [] } },
            { consistency: "strong" }
          )
        );

        const restricted = yield* withApi(b, deviceB.token, (api) =>
          eventually(
            "read only to reach the peer",
            detailOf(api, child),
            (detail) =>
              Option.exists(
                threadOf(detail),
                (thread) => thread.permissions.mode === "read-only"
              )
          )
        );

        yield* withApi(a, deviceA.token, (api) =>
          api.RequestStop({ threadId: child, subagents: "keep" })
        );

        const stopped = yield* withApi(b, deviceB.token, (api) =>
          eventually(
            "the stop to reach the peer",
            detailOf(api, child),
            (detail) =>
              Option.exists(threadOf(detail), (thread) => thread.stopRequested)
          )
        );
        const secret = yield* a.server.vault.peer(b.server.brainId);
        const asPeer = peerToken(
          a.server.brainId,
          Option.match(secret, {
            onNone: () => "missing",
            onSome: (found) => Redacted.value(found.bearerToken),
          })
        );
        const statuses = {
          aOnA: yield* whoami(a, bearer(deviceA.token)),
          bOnA: yield* whoami(a, bearer(deviceB.token)),
          aOnB: yield* whoami(b, bearer(deviceA.token)),
          peerOnB: yield* whoami(b, bearer(asPeer)),
          peerLinks: (yield* postJson(
            `${b.server.baseUrl}/api/peers/link`,
            { baseUrl: a.server.baseUrl, pairingCode: "000000" },
            bearer(asPeer)
          )).status,
        };

        yield* b.stop;
        yield* a.stop;

        expect({
          linked: linked.status,
          origin: remoteThread.origin,
          lineage: Option.map(
            remoteThread.lineage,
            (line) => line.parentThreadId
          ),
          model: remoteThread.model,
          mode: Option.map(
            threadOf(restricted),
            (thread) => thread.permissions.mode
          ),
          settledNotes: notes.filter(
            (entry) =>
              entry.kind === NOTE_ENTRY_KIND &&
              JSON.stringify(entry.data).includes(child)
          ).length,
          stopRequested: Option.map(
            threadOf(stopped),
            (thread) => thread.stopRequested
          ),
          statuses,
        }).toStrictEqual({
          linked: 200,
          origin: Option.some(a.server.brainId),
          lineage: Option.some(ids.threadId),
          model: Option.some(PEER_MODEL),
          mode: Option.some("read-only"),
          settledNotes: 1,
          stopRequested: Option.some(true),
          statuses: {
            aOnA: 200,
            bOnA: 401,
            aOnB: 401,
            peerOnB: 200,
            peerLinks: 403,
          },
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "approves and stops a proposed workflow, then binds a goal and records a user verdict",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-workflow-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-workflow"),
          threadId: ThreadId.make("t-e2e-workflow"),
        };
        const workflowId = WorkflowId.make("wf-e2e-survey");
        const launchApproval = ApprovalId.make("wf-e2e-launch");
        const goalApproval = ApprovalId.make("goal-e2e-criteria");
        const scriptHash = ScriptHash.make("sha256-e2e-survey");
        const tests = CriterionId.make("tests-pass");
        const docs = CriterionId.make("docs-updated");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Workflow laptop");

        yield* withApi(brain, device.token, (api) =>
          addProjectThread(api, ids, root)
        );
        yield* brain.access.run(
          Effect.gen(function* () {
            const workflows = yield* Workflow;

            yield* workflows.send(
              new ProposeWorkflow({
                workflowId,
                threadId: ids.threadId,
                origin: Option.none(),
                launchRunId: RunId.make("run-e2e-launch"),
                approvalId: launchApproval,
                name: Title.make("Survey"),
                description: "Survey the repository in two nodes",
                envelope: {
                  scriptHash,
                  models: [{ spec: FAUX_MODEL, write: true }],
                  modes: ["auto"],
                  maxNodes: 2,
                  budget: NO_LIMIT_BUDGET,
                },
                callSites: [],
                phases: [Title.make("Look")],
              })
            );
          })
        );
        yield* requestApproval(brain, launchApproval, ids.threadId, {
          _tag: "workflow_launch",
          workflowId,
          scriptHash,
          nodeCount: 2,
          budget: NO_LIMIT_BUDGET,
          plan: Option.none(),
        });

        const stepsOf = (api: CairnClient) =>
          Effect.map(api.WorkflowStepsView.get(ids.threadId), (steps) =>
            Option.fromUndefinedOr(
              steps?.workflows.find((step) => step.workflowId === workflowId)
            )
          );
        const workflow = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            const proposed = yield* eventually(
              "the workflow to be proposed",
              stepsOf(api),
              statusIs("proposed")
            );

            yield* api.AnswerWorkflowLaunch(
              {
                approvalId: launchApproval,
                workflowId,
                decision: "go",
                note: Option.none(),
                budget: Option.none(),
                decider: Option.none(),
              },
              { consistency: "strong" }
            );

            const approved = yield* eventually(
              "the workflow to be approved",
              stepsOf(api),
              statusIs("approved")
            );

            const stopped = yield* api.StopWorkflow(
              { workflowId },
              { consistency: "strong" }
            );

            const again = yield* api.StopWorkflow({ workflowId });

            return { proposed, approved, stopped, again };
          })
        );

        yield* requestApproval(brain, goalApproval, ids.threadId, {
          _tag: "goal_criteria",
          objective: "Ship the survey",
          criteria: [
            { id: tests, text: "The tests pass", judge: { _tag: "user" } },
            { id: docs, text: "The docs say so", judge: { _tag: "user" } },
          ],
        });

        const goal = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AnswerGoalCriteria(
              {
                approvalId: goalApproval,
                threadId: ids.threadId,
                decision: "accept",
                note: Option.none(),
                decider: Option.none(),
              },
              { consistency: "strong" }
            );

            const bound = yield* eventually(
              "the goal to bind",
              api.GoalPanelView.get(ids.threadId),
              (panel) => panel !== null && panel.goal._tag === "Bound"
            );

            yield* api.MarkUserCriterion(
              {
                threadId: ids.threadId,
                criterionId: tests,
                ok: true,
                note: Option.some("Green locally"),
              },
              { consistency: "strong" }
            );

            const marked = yield* eventually(
              "the user verdict to count",
              api.GoalPanelView.get(ids.threadId),
              (panel) => panel !== null && panel.tally.met === 1
            );
            const wrongJudge = yield* api
              .MarkUserCriterion({
                threadId: ThreadId.make("t-e2e-no-goal"),
                criterionId: tests,
                ok: true,
                note: Option.none(),
              })
              .pipe(Effect.flip);

            return { bound, marked, wrongJudge };
          })
        );

        yield* brain.stop;

        expect({
          proposed: Option.map(workflow.proposed, (step) => step.stoppable),
          approvedStoppable: Option.map(
            workflow.approved,
            (step) => step.stoppable
          ),
          stopCommits: [workflow.stopped.version, workflow.again.version],
          phases: Option.map(workflow.approved, (step) =>
            step.phases.map((phase) => phase.title)
          ),
          boundTally: goal.bound?.tally,
          markedTally: goal.marked?.tally,
          unbound: goal.wrongJudge._tag,
        }).toStrictEqual({
          proposed: Option.some(false),
          approvedStoppable: Option.some(true),
          stopCommits: [3, 3],
          phases: Option.some(["Look"]),
          boundTally: { met: 0, notMet: 0, total: 2 },
          markedTally: { met: 1, notMet: 0, total: 2 },
          unbound: "GoalNotBound",
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );

  it.live(
    "admits each auth mode, refuses an open local bind, guards socket origins and tickets, limits pairing and revokes live sockets",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-auth-");
        const root = path.join(dir, "project");
        const ids = {
          projectId: ProjectId.make("p-e2e-auth"),
          threadId: ThreadId.make("t-e2e-auth"),
        };
        const allowedOrigin = "https://cairn.example.test";

        mkdirSync(root);

        const proxy = yield* bootBrain({
          dataDir: path.join(dir, "proxy"),
          patch: {
            authMode: Option.some("proxy"),
            trustedProxyHeader: Option.some("remote-user"),
            trustedProxyUser: Option.some("owner"),
          },
        });
        const proxyStatuses = [
          yield* whoami(proxy, { "remote-user": "owner" }),
          yield* whoami(proxy, { "remote-user": "intruder" }),
          yield* whoami(proxy, {}),
        ];

        yield* proxy.stop;

        const tailscale = yield* bootBrain({
          dataDir: path.join(dir, "tailscale"),
          patch: {
            authMode: Option.some("tailscale"),
            owner: Option.some("owner@example.test"),
          },
        });
        const tailscaleStatuses = [
          yield* whoami(tailscale, {
            "tailscale-user-login": "owner@example.test",
          }),
          yield* whoami(tailscale, {
            "tailscale-user-login": "intruder@example.test",
          }),
          yield* whoami(tailscale, {}),
        ];

        yield* tailscale.stop;

        const local = yield* bootBrain({
          dataDir: path.join(dir, "local"),
          patch: { authMode: Option.some("local") },
        });
        const localStatuses = [
          yield* whoami(local, {}),
          yield* whoami(local, bearer("dev.unknown.secret")),
        ];

        yield* local.stop;

        const openLocal = {
          ...EMPTY_PATCH,
          listenHost: Option.some("0.0.0.0"),
          authMode: Option.some("local" as const),
        };
        const refusedConfig = yield* resolveBrainConfig(
          path.join(dir, "open"),
          { brainId: BrainId.make("brain-e2e-open"), ...EMPTY_PATCH },
          "test",
          openLocal
        ).pipe(Effect.flip);
        const refusedBoot = yield* bootBrain({
          dataDir: path.join(dir, "open"),
          patch: {
            listenHost: openLocal.listenHost,
            authMode: openLocal.authMode,
          },
        }).pipe(Effect.exit);

        const brain = yield* bootBrain({
          dataDir: path.join(dir, "token"),
          patch: { allowedOrigins: Option.some([allowedOrigin]) },
        });
        const owner = yield* pairDevice(brain, "Owner laptop");
        const phone = yield* pairDevice(brain, "Lost phone");

        yield* withApi(brain, owner.token, (api) =>
          addProjectThread(api, ids, root)
        );
        yield* harnessIdle(brain, ids.threadId);

        const tokenStatuses = [
          yield* whoami(brain, bearer(owner.token)),
          yield* whoami(brain, {}),
          yield* whoami(brain, bearer("dev.unknown.secret")),
        ];
        const foreignTicket = yield* wsTicket(brain, owner.token);
        const foreignOrigin = yield* handshake(
          transcriptUrl(brain, ids.threadId, foreignTicket),
          { origin: "https://elsewhere.example.test" }
        );
        const ticket = yield* wsTicket(brain, owner.token);
        const firstUse = yield* handshake(
          transcriptUrl(brain, ids.threadId, ticket),
          { origin: allowedOrigin }
        );
        const secondUse = yield* handshake(
          transcriptUrl(brain, ids.threadId, ticket),
          { origin: allowedOrigin }
        );

        const issued = yield* brain.server.authGate.issuePairingCode();
        const wrongCodes = yield* Effect.forEach(
          ["WRONG1", "WRONG2", "WRONG3", "WRONG4", "WRONG5"],
          (code) =>
            postJson(`${brain.server.baseUrl}/api/auth/pair`, {
              code,
              label: "Guessing tablet",
            }).pipe(Effect.map((reply) => reply.status))
        );
        const wipedCode = yield* postJson(
          `${brain.server.baseUrl}/api/auth/pair`,
          { code: issued.code, label: "Late tablet" }
        );

        const phoneTicket = yield* wsTicket(brain, phone.token);
        const revoked = yield* Effect.scoped(
          Effect.gen(function* () {
            const opened = yield* openSocket(
              transcriptUrl(brain, ids.threadId, phoneTicket)
            );

            if (opened._tag !== "Open") {
              return { code: opened.code, reason: "refused" };
            }

            yield* withApi(brain, owner.token, (api) =>
              api.RevokeDevice(
                { deviceId: DeviceId.make(phone.deviceId) },
                { consistency: "strong" }
              )
            );

            return yield* opened.socket.closed.pipe(
              Effect.timeout(Duration.millis(EVENTUALLY_LIMIT)),
              Effect.orElseSucceed(() => ({ code: -1, reason: "still open" }))
            );
          })
        );
        const revokedWhoami = yield* whoami(brain, bearer(phone.token));
        const ownerAfter = yield* whoami(brain, bearer(owner.token));

        yield* brain.stop;

        expect({
          proxyStatuses,
          tailscaleStatuses,
          localStatuses,
          refusedConfig: [refusedConfig._tag, refusedConfig.reason],
          refusedBoot: Exit.match(refusedBoot, {
            onSuccess: () => "booted",
            onFailure: (cause) => {
              const failure = Cause.squash(cause);

              return failure instanceof ConfigError
                ? failure.reason
                : String(failure);
            },
          }),
          tokenStatuses,
          sockets: [foreignOrigin, firstUse, secondUse],
          wrongCodes,
          wipedCode: wipedCode.status,
          revoked,
          revokedWhoami,
          ownerAfter,
        }).toStrictEqual({
          proxyStatuses: [200, 401, 401],
          tailscaleStatuses: [200, 401, 401],
          localStatuses: [200, 401],
          refusedConfig: ["ConfigError", "insecure_local_bind"],
          refusedBoot: "insecure_local_bind",
          tokenStatuses: [200, 401, 401],
          sockets: [403, 101, 401],
          wrongCodes: [401, 401, 401, 401, 401],
          wipedCode: 401,
          revoked: { code: 4401, reason: "revoked" },
          revokedWhoami: 401,
          ownerAfter: 200,
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
