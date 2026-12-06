import { ApprovalId, ProjectId, RunId, ThreadId } from "@cairn/protocol/Ids";
import type { RuntimeRequestKind } from "@cairn/protocol/Policy";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import { partitionSidebarThreads } from "./Sidebar.ts";
import {
  childInputsTitle,
  childrenAsking,
  isSubagentThread,
  parentBannerOf,
  pendingSubagentRequests,
  sidebarRowThreadId,
  subagentDescendants,
  subagentRequestOf,
} from "./SubagentRollup.ts";
import type { RollupRow } from "./SubagentRollup.ts";

const NOW = DateTime.makeUnsafe("2026-04-10T12:00:00.000Z");

const NAMES = [
  "root",
  "child",
  "grandchild",
  "review",
  "review-helper",
  "sibling",
  "orphan",
  "missing",
  "unknown",
  "loop-a",
  "loop-b",
  "subagent",
  "archived",
  "defaults",
];

const id = (name: string) =>
  ThreadId.make(
    `01890a5d-ac96-774b-bcce-b302099a${String(NAMES.indexOf(name) + 1).padStart(4, "0")}`
  );

const request = (kind: RuntimeRequestKind) =>
  Option.some({
    id: ApprovalId.make(`apr_${kind}`),
    kind,
    createdAt: NOW,
    origin: Option.none(),
  });

const lineage = (parent: ThreadId, root: ThreadId = parent) =>
  Option.some({
    parentThreadId: parent,
    relationshipToParent: "subagent" as const,
    rootThreadId: root,
  });

const top = (name: string): RollupRow => ({
  id: id(name),
  title: name,
  lineage: Option.none(),
  activity: "idle",
  activeRunId: Option.none(),
  pendingRuntimeRequest: Option.none(),
});

const subagentOf = (
  name: string,
  parent: ThreadId,
  root: ThreadId = parent
): RollupRow => ({
  ...top(name),
  lineage: lineage(parent, root),
  activity: "running",
  activeRunId: Option.some(RunId.make(NAMES.indexOf(name) + 1)),
});

const ROW_DEFAULTS: ThreadShell = {
  id: id("defaults"),
  projectId: ProjectId.make("prj_1"),
  title: "defaults",
  provider: "opencode-go",
  modelId: "small",
  thinkingLevel: "off",
  runtimeMode: "full-access",
  branch: Option.none(),
  worktreePath: Option.none(),
  activity: "idle",
  activeRunId: Option.none(),
  latestRunRequestedAt: Option.none(),
  latestRunStartedAt: Option.none(),
  latestRunCompletedAt: Option.none(),
  queueLength: 0,
  lastError: Option.none(),
  lastErrorClass: Option.none(),
  usageLimitResetAt: Option.none(),
  waitingFor: "none",
  pendingRuntimeRequest: Option.none(),
  latestVisibleMessage: Option.none(),
  latestUserMessageAt: Option.none(),
  createdAt: NOW,
  updatedAt: NOW,
  archivedAt: Option.none(),
  settledOverride: Option.none(),
  settledAt: Option.none(),
  unsettledAt: Option.none(),
  snoozedUntil: Option.none(),
  snoozedAt: Option.none(),
  pinnedAt: Option.none(),
  pinOrderKey: Option.none(),
  activeOrderKey: Option.none(),
  autoSettleDisabledAt: Option.none(),
  lastVisitedAt: Option.none(),
  lineage: Option.none(),
  subagents: { working: 0, asking: 0, settled: 0, failed: 0 },
  goal: Option.none(),
  spend: Option.none(),
  pendingCount: 0,
};

const shell = (
  row: RollupRow,
  overrides: Partial<ThreadShell> = {}
): ThreadShell => ({
  ...ROW_DEFAULTS,
  ...row,
  ...overrides,
});

describe("subagent request rollup", () => {
  it("counts a subagent question on its parent only while the subagent runs", () => {
    const root = top("root");

    const child = {
      ...subagentOf("child", root.id),
      pendingRuntimeRequest: request("user-input"),
    };

    assert.deepStrictEqual(
      [...pendingSubagentRequests([root, child])],
      [[root.id, "input"]]
    );
    assert.deepStrictEqual(
      childrenAsking(root.id, [root, child]).map((thread) => thread.id),
      [child.id]
    );

    const queued = { ...child, activity: "waiting" as const };

    assert.deepStrictEqual(
      childrenAsking(root.id, [root, queued]).map((thread) => thread.id),
      [child.id]
    );

    const finished = {
      ...child,
      activity: "idle" as const,
      activeRunId: Option.none(),
    };

    assert.deepStrictEqual(childrenAsking(root.id, [root, finished]), []);
    assert.strictEqual(pendingSubagentRequests([root, finished]).size, 0);
  });

  it("counts a brief with no live run, since no run holds one", () => {
    const root = top("root");

    const child = {
      ...subagentOf("child", root.id),
      activity: "idle" as const,
      activeRunId: Option.none(),
      pendingRuntimeRequest: request("brief"),
    };

    assert.deepStrictEqual(subagentRequestOf(child), Option.some("go"));
    assert.deepStrictEqual(
      [...pendingSubagentRequests([root, child])],
      [[root.id, "go"]]
    );
  });

  it("rolls a brief up as Go: below an approval, above a question (U-14)", () => {
    const root = top("root");

    const briefing = {
      ...subagentOf("child", root.id),
      pendingRuntimeRequest: request("brief"),
    };

    const asking = {
      ...subagentOf("sibling", root.id),
      pendingRuntimeRequest: request("user-input"),
    };

    const approving = {
      ...subagentOf("review", root.id),
      pendingRuntimeRequest: request("tool-call"),
    };

    const rollup = (threads: ReadonlyArray<RollupRow>) =>
      pendingSubagentRequests(threads).get(root.id);

    assert.strictEqual(rollup([root, asking, briefing]), "go");
    assert.strictEqual(rollup([root, briefing, asking]), "go");
    assert.strictEqual(rollup([root, briefing, approving]), "approval");
    assert.strictEqual(rollup([root, approving, briefing]), "approval");
  });

  it("brings a nested subagent's approval to every ancestor, over input", () => {
    const root = top("root");
    const child = subagentOf("review", root.id);
    const grandchild = subagentOf("review-helper", child.id, root.id);

    const sibling = {
      ...subagentOf("sibling", root.id),
      pendingRuntimeRequest: request("user-input"),
    };

    const approving = {
      ...grandchild,
      pendingRuntimeRequest: request("executor-call"),
    };

    assert.strictEqual(
      pendingSubagentRequests([root, child, grandchild]).size,
      0
    );

    const requests = pendingSubagentRequests([root, child, approving, sibling]);

    assert.strictEqual(requests.get(root.id), "approval");
    assert.strictEqual(requests.get(child.id), "approval");
    assert.isFalse(requests.has(approving.id));

    const asking = childrenAsking(root.id, [root, child, approving]);

    assert.deepStrictEqual(
      asking.map((thread) => thread.id),
      [grandchild.id]
    );
    assert.strictEqual(childInputsTitle(asking), "Subagent · Approval");
    assert.strictEqual(
      childInputsTitle([approving, sibling]),
      "2 subagents need you"
    );
    assert.strictEqual(childInputsTitle([sibling]), "Subagent · Input");
  });

  it("names a child's brief in the rows' word, Waiting for Go, never Approval (U-14)", () => {
    const briefing = {
      ...subagentOf("subagent", id("root")),
      pendingRuntimeRequest: request("brief"),
    };

    assert.strictEqual(
      childInputsTitle([briefing]),
      "Subagent · Waiting for Go"
    );
    assert.strictEqual(
      childInputsTitle([briefing, briefing]),
      "2 subagents · Waiting for Go"
    );
  });

  it("stops walking a lineage that loops or leaves the shell", () => {
    const loopA = subagentOf("loop-a", id("loop-b"));

    const loopB = {
      ...subagentOf("loop-b", loopA.id),
      pendingRuntimeRequest: request("tool-call"),
    };

    const orphan = {
      ...subagentOf("orphan", id("missing")),
      pendingRuntimeRequest: request("user-input"),
    };

    const requests = pendingSubagentRequests([loopA, loopB, orphan]);

    assert.strictEqual(requests.get(loopA.id), "approval");
    assert.strictEqual(requests.get(id("missing")), "input");
    assert.strictEqual(requests.size, 2);
  });
});

describe("the parent banner", () => {
  const root = top("root");

  const sibling = {
    ...subagentOf("sibling", root.id),
    pendingRuntimeRequest: request("user-input"),
  };

  const helper = {
    ...subagentOf("review-helper", id("review"), root.id),
    pendingRuntimeRequest: request("tool-call"),
  };

  const review = subagentOf("review", root.id);

  it("names every asking descendant, nearest first, and opens the first", () => {
    const banner = parentBannerOf(root.id, [root, review, helper, sibling]);

    assert.deepStrictEqual(
      Option.map(banner, (found) => ({
        title: found.title,
        children: found.children.map((child) => child.title),
        first: found.first.title,
        request: found.request,
      })),
      Option.some({
        title: "2 subagents need you",
        children: ["sibling", "review-helper"],
        first: "sibling",
        request: "input" as const,
      })
    );
    assert.deepStrictEqual(
      Option.map(parentBannerOf(review.id, [root, review, helper]), (found) => [
        found.title,
        found.request,
      ]),
      Option.some(["Subagent · Approval", "approval"])
    );
  });

  it("hides while the parent asks the user itself, and when no child asks", () => {
    const asking = { ...root, pendingRuntimeRequest: request("user-input") };

    assert.deepStrictEqual(
      parentBannerOf(root.id, [asking, sibling]),
      Option.none()
    );
    assert.deepStrictEqual(
      parentBannerOf(root.id, [root, review]),
      Option.none()
    );
    assert.deepStrictEqual(
      parentBannerOf(id("missing"), [sibling]),
      Option.none()
    );

    const stopped = {
      ...sibling,
      activity: "idle" as const,
      activeRunId: Option.none(),
    };

    assert.deepStrictEqual(
      parentBannerOf(root.id, [root, stopped]),
      Option.none()
    );
  });
});

describe("a thread's subagents, for Stop all", () => {
  it("lists every descendant nearest first, and walks a loop once", () => {
    const root = top("root");
    const child = subagentOf("child", root.id);
    const sibling = subagentOf("sibling", root.id);
    const grandchild = subagentOf("grandchild", child.id, root.id);
    const loopA = subagentOf("loop-a", id("loop-b"));
    const loopB = subagentOf("loop-b", loopA.id);

    const threads = [grandchild, root, child, sibling, loopA, loopB];

    assert.deepStrictEqual(
      subagentDescendants(root.id, threads).map((thread) => thread.title),
      ["child", "sibling", "grandchild"]
    );
    assert.deepStrictEqual(subagentDescendants(grandchild.id, threads), []);
    assert.deepStrictEqual(
      subagentDescendants(loopA.id, threads).map((thread) => thread.title),
      ["loop-b"]
    );
  });
});

describe("sidebar thread lineage helpers", () => {
  it("keeps only top-level, unarchived threads in the sidebar's shelves", () => {
    const root = shell(top("root"));
    const subagent = shell(subagentOf("subagent", root.id));
    const archived = shell(top("archived"), { archivedAt: Option.some(NOW) });
    const partition = partitionSidebarThreads([root, subagent, archived], NOW);

    assert.deepStrictEqual(
      [
        ...partition.pinned,
        ...partition.active,
        ...partition.snoozed,
        ...partition.settled,
      ].map((thread) => thread.id),
      [root.id]
    );
  });

  it("identifies subagent threads so the sidebar can hide them", () => {
    assert.isTrue(isSubagentThread(subagentOf("child", id("root"))));
    assert.isFalse(isSubagentThread(top("root")));
  });

  it("maps an open subagent to its nearest visible ancestor's sidebar row", () => {
    const root = top("root");
    const child = subagentOf("child", root.id);
    const grandchild = subagentOf("grandchild", child.id, root.id);
    const orphan = subagentOf("orphan", id("missing"));
    const threads = [root, child, grandchild, orphan];

    assert.strictEqual(sidebarRowThreadId(child.id, threads), root.id);
    assert.strictEqual(sidebarRowThreadId(grandchild.id, threads), root.id);
    assert.strictEqual(sidebarRowThreadId(root.id, threads), root.id);
    assert.strictEqual(sidebarRowThreadId(orphan.id, threads), orphan.id);
    assert.strictEqual(
      sidebarRowThreadId(id("unknown"), threads),
      id("unknown")
    );

    const loopA = subagentOf("loop-a", id("loop-b"));
    const loopB = subagentOf("loop-b", loopA.id);

    assert.strictEqual(sidebarRowThreadId(loopA.id, [loopA, loopB]), loopA.id);
  });
});
