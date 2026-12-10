import { mkdirSync } from "node:fs";
import path from "node:path";

import { RequestLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { ApprovalId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { DisplayText, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { ApprovalRequester } from "@cairn/harness/tools/ApprovalGate";
import { WRITE_FILE } from "@cairn/harness/tools/CodingTools";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";

import { DomainAccess } from "../src/model/DomainAccess.ts";
import { ApprovalRequesterLive } from "../src/rim/ApprovalRequesterLive.ts";
import {
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  respond,
  textTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, CairnClient } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const ROUTING_LIMIT = testLimit(60_000);

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

const ids = {
  projectId: ProjectId.make("p-e2e-routing"),
  threadId: ThreadId.make("t-e2e-routing"),
};

const child = ThreadId.make("t-e2e-routing-child");

const grandchildOf = ThreadId.make("t-e2e-routing-node");

const addProjectThread = (api: CairnClient, root: string) =>
  Effect.gen(function* () {
    yield* api.AddProject({
      projectId: ids.projectId,
      title: Title.make("Routing"),
      root,
      isScratch: false,
    });
    yield* api.LaunchProjectThread(
      {
        threadId: ids.threadId,
        projectId: ids.projectId,
        launch: {
          title: Option.none(),
          model: Option.some(FAUX_MODEL),
          workspace: projectCheckout,
          modeCeiling: "full-access",
          permissions: { mode: "full-access", allow: [] },
          budget: NO_LIMIT_BUDGET,
        },
      },
      { consistency: "strong" }
    );
  });

const launchChild = (
  brain: Brain,
  threadId: ThreadId,
  relation: "subagent" | "workflow_node"
) =>
  brain.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;

      yield* threads
        .send(
          new RequestLaunch({
            threadId,
            projectId: ids.projectId,
            lineage: Option.some({
              parentThreadId: ids.threadId,
              rootThreadId: ids.threadId,
              relation,
            }),
            launch: {
              title: Option.none(),
              model: Option.some(FAUX_MODEL),
              workspace: projectCheckout,
              modeCeiling: "auto",
              permissions: { mode: "auto", allow: [] },
              budget: NO_LIMIT_BUDGET,
            },
            initialPrompt: Option.none(),
            doneWhen: Option.none(),
          })
        )
        .pipe(asSystem("test"));
    })
  );

const requestGate = (
  brain: Brain,
  approvalId: ApprovalId,
  threadId: ThreadId,
  taskId: number
) =>
  Effect.gen(function* () {
    const requester = yield* ApprovalRequester;

    yield* requester.request({
      approvalId,
      threadId,
      toolName: WRITE_FILE,
      action: "edit",
      summary: DisplayText.make(`write from ${threadId}`),
      taskId,
    });
  }).pipe(
    Effect.provide(
      ApprovalRequesterLive.pipe(
        Layer.provide(Layer.succeed(DomainAccess, brain.access))
      )
    )
  );

const routeOf = (detail: ThreadDetail | null, approvalId: ApprovalId) =>
  Option.map(
    Option.fromUndefinedOr(
      [
        ...(detail?.approvals ?? []),
        ...(detail?.descendantRequests ?? []),
      ].find((line) => line.approvalId === approvalId)
    ),
    ({ approval }) => ({
      threadId: approval.threadId,
      parentThreadId: approval.parentThreadId,
      rootThreadId: approval.rootThreadId,
      route: approval.route,
      kind: approval.kind,
      status: approval.status,
    })
  );

describe("tool approval routing", () => {
  it.live(
    "asks the user for every tool approval, a child's too, and keeps its parent and root so the parent's view lists it",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-routing-");
        const root = path.join(dir, "project");
        const topGate = ApprovalId.make("gate-e2e-routing-top");
        const childGate = ApprovalId.make("gate-e2e-routing-child");
        const nodeGate = ApprovalId.make("gate-e2e-routing-node");

        mkdirSync(root);

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Routing laptop");

        yield* respond(
          brain,
          ["child", "node", "spare"].map(() => textTurn("Ready."))
        );
        yield* withApi(brain, device.token, (api) =>
          addProjectThread(api, root)
        );
        yield* launchChild(brain, child, "subagent");
        yield* launchChild(brain, grandchildOf, "workflow_node");
        yield* withApi(brain, device.token, (api) =>
          Effect.forEach(
            [ids.threadId, child, grandchildOf],
            (threadId) =>
              eventually(
                `${threadId} to be known`,
                api.ThreadDetailView.get(threadId),
                (detail) => detail !== null && detail.thread._tag === "Thread"
              ),
            { discard: true }
          )
        );
        yield* requestGate(brain, topGate, ids.threadId, 1);
        yield* requestGate(brain, childGate, child, 2);
        yield* requestGate(brain, nodeGate, grandchildOf, 3);

        const seen = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            const parent = yield* eventually(
              "the parent to list its own and its children's approvals",
              api.ThreadDetailView.get(ids.threadId),
              (detail) =>
                [topGate, childGate, nodeGate].every((approvalId) =>
                  Option.isSome(routeOf(detail, approvalId))
                )
            );
            const own = yield* eventually(
              "the child to list its own approval",
              api.ThreadDetailView.get(child),
              (detail) => Option.isSome(routeOf(detail, childGate))
            );

            return {
              top: routeOf(parent, topGate),
              child: routeOf(parent, childGate),
              node: routeOf(parent, nodeGate),
              childOwn: routeOf(own, childGate),
              parentOwn: (parent?.approvals ?? []).map(
                (line) => line.approvalId
              ),
              parentBelow: (parent?.descendantRequests ?? [])
                .map((line) => line.approvalId)
                .toSorted(),
            };
          })
        );

        yield* brain.stop;

        const asked = (
          threadId: ThreadId,
          parentThreadId: Option.Option<ThreadId>
        ) =>
          Option.some({
            threadId,
            parentThreadId,
            rootThreadId: ids.threadId,
            route: "user",
            kind: "tool_gate",
            status: "pending",
          });

        expect(seen).toStrictEqual({
          top: asked(ids.threadId, Option.none()),
          child: asked(child, Option.some(ids.threadId)),
          node: asked(grandchildOf, Option.some(ids.threadId)),
          childOwn: asked(child, Option.some(ids.threadId)),
          parentOwn: [topGate],
          parentBelow: [childGate, nodeGate].toSorted(),
        });
      }).pipe(Effect.scoped),
    ROUTING_LIMIT
  );
});
