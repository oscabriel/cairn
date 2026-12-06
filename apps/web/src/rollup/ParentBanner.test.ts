// Scene tests for the parent banner (plan 6D): a child's approval shows on its parent's page in the
// rows' word ("Subagent · Approval"), the child named and Open linking to it; two children asking
// for different things are both named, each with its word; the banner hides while the parent asks
// the user itself, on a child's own page, and when no child asks.

import {
  asking,
  NOW,
  rowId,
  shellRow,
} from "@cairn/client-logic/ShellRowTestKit";
import { ApprovalId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { Locator } from "effect/ui/testing";

import { AppRoute, threadHref } from "../Route.ts";
import { runScene } from "../ui/SceneFixture.ts";
import { parentBanner, parentBannerFor } from "./ParentBanner.ts";

const PARENT = 1;

const childOf = (
  n: number,
  title: string,
  overrides: Partial<ThreadShell> = {}
): ThreadShell =>
  shellRow(n, {
    title,
    lineage: Option.some({
      parentThreadId: rowId(PARENT),
      relationshipToParent: "subagent",
      rootThreadId: rowId(PARENT),
    }),
    ...asking(`apr_${String(n)}`),
    ...overrides,
  });

/** A child's tool call waiting for the user's approval. */
const approval = (n: number): Partial<ThreadShell> => ({
  pendingRuntimeRequest: Option.some({
    id: ApprovalId.make(`apr_${String(n)}`),
    kind: "tool-call",
    createdAt: NOW,
    origin: Option.none(),
  }),
});

const modelOf = (open: number, threads: ReadonlyArray<ThreadShell>) => ({
  route: AppRoute.Thread({ params: { threadId: rowId(open) } }),
  shell: Option.some({ snapshotSequence: 1, projects: [], threads }),
});

/** Runs `steps` over a scene of the banner on thread `open`'s page. */
const sceneOf = (
  open: number,
  threads: ReadonlyArray<ThreadShell>,
  steps: Parameters<typeof runScene>[1]
) => {
  runScene((h) => [parentBanner(modelOf(open, threads), h)], steps);
};

const banner = Locator.testId("parent-banner");

const child = Locator.testId("parent-banner-child");

const open = Locator.testId("parent-banner-open");

describe("the parent banner", () => {
  it("names a child that needs approval and opens it", () => {
    const threads = [
      shellRow(PARENT, { title: "Plan the port" }),
      childOf(2, "Fetch the page", approval(2)),
    ];

    sceneOf(PARENT, threads, (scene) => {
      scene
        .expect(banner)
        .toHaveAttribute("data-request", "approval")
        .expect(Locator.attr("data-slot", "parent-banner-title"))
        .toHaveText("Subagent · Approval")
        .expect(child)
        .toHaveText("Fetch the page")
        .expect(child)
        .toHaveAttribute("href", threadHref(rowId(2)))
        .expect(
          Locator.and(
            child,
            Locator.className("pointer-coarse:min-h-(--hit-target)")
          )
        )
        .toExist()
        .expect(open)
        .toHaveText("Open")
        .expect(open)
        .toHaveAttribute("href", threadHref(rowId(2)));

      // The banner draws links only: it sends nothing of its own.
      assert.lengthOf(scene.pending, 0);
    });
  });

  it("names every asking child, and opens the first one's question", () => {
    const threads = [
      shellRow(PARENT, { title: "Plan the port" }),
      childOf(2, "Pick a folder"),
      childOf(3, "Fetch the page", approval(3)),
    ];

    const found = parentBannerFor(modelOf(PARENT, threads));

    assert.deepStrictEqual(
      Option.map(found, (each) => [
        each.title,
        each.children.map((row) => row.title),
        each.request,
      ]),
      Option.some([
        "2 subagents need you",
        ["Pick a folder", "Fetch the page"],
        "input",
      ])
    );

    sceneOf(PARENT, threads, (scene) => {
      scene
        .expect(banner)
        .toHaveText(/Pick a folder \(Input\), Fetch the page \(Approval\)/u)
        .expect(open)
        .toHaveText("Open");
    });
  });

  it("hides while the parent asks the user, on the child's page, and when nothing asks", () => {
    const asker = childOf(2, "Pick a folder");

    const cases: ReadonlyArray<[number, ReadonlyArray<ThreadShell>]> = [
      [PARENT, [shellRow(PARENT, asking("esc-1")), asker]],
      [2, [shellRow(PARENT), asker]],
      [
        PARENT,
        [
          shellRow(PARENT),
          childOf(2, "Pick a folder", { pendingRuntimeRequest: Option.none() }),
        ],
      ],
      [PARENT, []],
    ];

    for (const [page, threads] of cases) {
      assert.isTrue(Option.isNone(parentBannerFor(modelOf(page, threads))));

      sceneOf(page, threads, (scene) => {
        scene.expect(banner).toBeAbsent();
      });
    }

    assert.isTrue(
      Option.isNone(
        parentBannerFor({ route: AppRoute.Hero(), shell: Option.none() })
      )
    );
  });
});
