import { mkdirSync } from "node:fs";
import path from "node:path";

import { CairnApi } from "@cairn/domain/CairnApi";
import { BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { ModelSpec, NO_LIMIT_BUDGET } from "@cairn/domain/Types";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schema,
  Scope,
} from "effect";

import { BrainServer, brainServer } from "../src/BrainServer.ts";
import { httpWithBearer } from "../src/ports/PeerLink.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const SMOKE_LIMIT = testLimit(60_000);

const PROJECT = ProjectId.make("p-smoke");

const THREAD = ThreadId.make("t-smoke");

const FAUX_MODEL = ModelSpec.make("faux/faux-1");

const Paired = Schema.Struct({
  deviceId: Schema.String,
  token: Schema.String,
  brainId: Schema.String,
  name: Schema.String,
});

const Descriptor = Schema.Struct({
  brainId: Schema.String,
  protocolVersion: Schema.Finite,
  authMode: Schema.String,
});

const WhoAmI = Schema.Struct({
  brainId: Schema.String,
  actor: Schema.Struct({ _tag: Schema.String }),
});

interface Reply {
  readonly status: number;
  readonly body: unknown;
}

const send = (url: string, init: RequestInit = {}) =>
  Effect.promise(async (): Promise<Reply> => {
    const response = await fetch(url, init);
    const text = await response.text();

    return {
      status: response.status,
      body: text === "" ? null : (JSON.parse(text) as unknown),
    };
  });

const reachable = (url: string) =>
  Effect.promise(async () => {
    try {
      await fetch(url);

      return true;
    } catch {
      return false;
    }
  });

const fauxModels = () => {
  const faux = fauxProvider();
  const models = createModels();

  models.setProvider(faux.provider);

  return HarnessModels.layerStatic(models);
};

const boot = (dataDir: string) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      brainServer({
        config: Option.some(testConfigInput(dataDir)),
        domainStore: "sqlite",
        harnessStore: "sqlite",
        harnessModels: Option.some(fauxModels()),
        bridge: false,
        agentDir: Option.none(),
      }),
      scope
    ).pipe(Effect.orDie);

    return {
      server: Context.get(context, BrainServer),
      stop: Scope.close(scope, Exit.void),
    };
  });

describe(BrainServer, () => {
  it.live(
    "boots, pairs a device, takes domain commands and shuts down cleanly",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-server-smoke-");
        const dataDir = path.join(dir, "data");
        const projectRoot = path.join(dir, "project");

        mkdirSync(projectRoot);

        const first = yield* boot(dataDir);
        const { server } = first;
        const pairWith = (code: string, label: string) =>
          send(`${server.baseUrl}/api/auth/pair`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ code, label }),
          });

        const descriptor = yield* send(`${server.baseUrl}/api/auth/descriptor`);
        const described = yield* Schema.decodeUnknownEffect(Descriptor)(
          descriptor.body
        );
        const health = yield* send(`${server.baseUrl}/health`);
        const anonymous = yield* send(`${server.baseUrl}/api/auth/whoami`);
        const wrongCode = yield* pairWith("000000", "Smoke phone");
        const issued = yield* server.authGate.issuePairingCode();
        const pairing = yield* pairWith(issued.code, "Smoke phone");
        const paired = yield* Schema.decodeUnknownEffect(Paired)(pairing.body);
        const bearer = { authorization: `Bearer ${paired.token}` };
        const whoami = yield* send(`${server.baseUrl}/api/auth/whoami`, {
          headers: bearer,
        });
        const identity = yield* Schema.decodeUnknownEffect(WhoAmI)(whoami.body);
        const reused = yield* pairWith(issued.code, "Second phone");
        const anonymousDomain = yield* send(`${server.domainUrl}/anything`, {
          method: "POST",
        });

        const domain = yield* Effect.scoped(
          Effect.gen(function* () {
            const api = yield* CairnApi.clientHttp(server.domainUrl);

            yield* api.AddProject({
              projectId: PROJECT,
              title: "Smoke",
              root: projectRoot,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              {
                threadId: THREAD,
                projectId: PROJECT,
                launch: {
                  title: Option.none(),
                  model: Option.some(FAUX_MODEL),
                  workspace: {
                    _tag: "ProjectCheckout",
                    branch: Option.none(),
                    path: Option.none(),
                  },
                  modeCeiling: "full-access",
                  permissions: { mode: "full-access", allow: [] },
                  budget: NO_LIMIT_BUDGET,
                },
              },
              { consistency: "strong" }
            );

            const sidebar = yield* api.ShellSidebarView.get(BRAIN_KEY);
            const detail = yield* api.ThreadDetailView.get(THREAD);

            return {
              sidebar: sidebar !== undefined,
              detail: detail !== undefined,
            };
          }).pipe(Effect.provide(httpWithBearer(Redacted.make(paired.token))))
        );

        yield* first.stop;

        const stillServing = yield* reachable(`${server.baseUrl}/health`);
        const second = yield* boot(dataDir);
        const again = yield* send(`${second.server.baseUrl}/api/auth/whoami`, {
          headers: bearer,
        });

        yield* second.stop;

        expect({
          descriptor: descriptor.status,
          sameBrain: described.brainId === server.brainId,
          authMode: described.authMode,
          health: health.status,
          anonymous: anonymous.status,
          wrongCode: wrongCode.status,
          pairing: pairing.status,
          pairedBrain: paired.brainId === server.brainId,
          whoami: whoami.status,
          actor: identity.actor._tag,
          reused: reused.status,
          anonymousDomain: anonymousDomain.status,
          domain,
          stillServing,
          rebootedBrain: second.server.brainId === server.brainId,
          tokenAfterReboot: again.status,
        }).toStrictEqual({
          descriptor: 200,
          sameBrain: true,
          authMode: "token",
          health: 200,
          anonymous: 401,
          wrongCode: 401,
          pairing: 200,
          pairedBrain: true,
          whoami: 200,
          actor: "Device",
          reused: 401,
          anonymousDomain: 401,
          domain: { sidebar: true, detail: true },
          stillServing: false,
          rebootedBrain: true,
          tokenAfterReboot: 200,
        });
      }).pipe(Effect.scoped),
    SMOKE_LIMIT
  );
});
