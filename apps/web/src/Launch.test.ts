// The root's side of a launch: a thread is launching while its launch waits in the outbox or its
// shell row is preparing; a launch the brain refuses puts its first message back in the thread's
// retry draft and opens that draft when the thread is on screen; and a failed launch's banner links
// the retry draft only once the composer reports that it holds one.

import { rowId, shellRow } from "@cairn/client-logic/ShellRowTestKit";
import { assert, describe, it } from "@effect/vitest";
import { Equal, Option } from "effect";

import { NavigateInternal } from "./Command.ts";
import { ComposerEvents } from "./composer/Message.ts";
import { retryDraftId } from "./composer/Update.ts";
import { outboxKey } from "./connection/Outbox.ts";
import { routedThreadPropsOf } from "./Frame.ts";
import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { AppRoute, draftHref } from "./Route.ts";
import { emptySnapshot, launchItem, liveModel } from "./TestFixtures.ts";
import { isLaunching, update } from "./Update.ts";

const THREAD = rowId(41);

const launch = launchItem(THREAD);

/** A live page on the thread's route, its shell holding `rows`. */
const onThread = (rows: Model["shell"]): Model => ({
  ...liveModel(1),
  route: AppRoute.Thread({ params: { threadId: THREAD } }),
  shell: rows,
});

const withRow = (overrides: Parameters<typeof shellRow>[1]) =>
  Option.some({
    ...emptySnapshot,
    threads: [shellRow(41, overrides)],
  });

describe("a launching thread", () => {
  it("is launching while its launch waits in the outbox or its row is preparing, and not after", () => {
    const queued: Model = {
      ...onThread(Option.some(emptySnapshot)),
      outbox: [launch],
    };

    assert.isTrue(isLaunching(queued, THREAD));
    assert.isTrue(
      isLaunching(onThread(withRow({ activity: "preparing" })), THREAD)
    );
    assert.isFalse(
      isLaunching(onThread(withRow({ activity: "running" })), THREAD)
    );
    // A launch another tab took over is not this tab's to wait on.
    assert.isFalse(
      isLaunching({ ...queued, outboxLeft: [outboxKey(launch)] }, THREAD)
    );
    // The thread page hears it as a prop, so a NotFound means "not yet".
    assert.isTrue(routedThreadPropsOf(queued).launching);
  });
});

describe("a launch the brain refuses", () => {
  it("puts the first message back in the thread's retry draft and opens it", () => {
    const sent: Model = {
      ...onThread(Option.some(emptySnapshot)),
      outbox: [launch],
      outboxInFlight: [outboxKey(launch)],
    };

    const refused = update(
      sent,
      Message.FailedOutboxItem({
        epoch: 1,
        key: outboxKey(launch),
        retryable: false,
        transport: false,
        message: "The project is gone.",
      })
    );

    assert.deepStrictEqual(refused.model.outbox, []);
    assert.isFalse(isLaunching(refused.model, THREAD));
    assert.deepStrictEqual(
      refused.model.composerRequests.map(({ request }) => request._tag),
      ["RestoreTurn"]
    );

    const reopen = NavigateInternal.make({
      url: draftHref(retryDraftId(THREAD)),
    });

    assert.isTrue(
      refused.commands.some(
        (command) =>
          command.name === reopen.name &&
          Equal.equals(command.args, reopen.args)
      )
    );
  });
});

describe("a failed launch's banner", () => {
  it("links the retry draft only once the composer reports holding it", () => {
    const failed = onThread(
      withRow({
        activity: "failed",
        lastError: Option.some("The provider answered 500."),
      })
    );

    assert.deepStrictEqual(
      routedThreadPropsOf(failed).launchFailure,
      Option.some({
        message: "The provider answered 500.",
        retryUrl: Option.none(),
      })
    );

    const reported = update(
      failed,
      Message.GotComposerEvent({
        event: ComposerEvents.ReportedDrafts({
          projectId: Option.none(),
          retryDraftIds: [retryDraftId(THREAD)],
        }),
      })
    ).model;

    assert.deepStrictEqual(
      routedThreadPropsOf(reported).launchFailure,
      Option.some({
        message: "The provider answered 500.",
        retryUrl: Option.some(draftHref(retryDraftId(THREAD))),
      })
    );
  });
});
