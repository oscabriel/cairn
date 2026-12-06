// The scratch overlay's thread comes from the turn, not from where the composer is now (U-16): the
// root asks the shell to adopt the thread a scratch turn launched, and the shell holds it whether
// or not the overlay still shows, saves it on the device and tells the root; a launch that did not
// start lets the thread go. Each request the root makes is applied once, in order, however often
// the props move.

import { ThreadId } from "@cairn/protocol/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Story } from "effect/ui/testing";

import { ConnectionState } from "../connection/Reconnect.ts";
import { AppRoute } from "../Route.ts";
import {
  DetectPlatform,
  FetchPreviousThreads,
  LoadScratch,
  ReadClock,
  SaveScratch,
} from "./Command.ts";
import { ShellNoDeps } from "./Layout.ts";
import type { ShellProps } from "./Layout.ts";
import { Events, Message } from "./Message.ts";
import { ShellRequest } from "./Model.ts";
import type { QueuedShellRequest } from "./Model.ts";
import { onProjectThread, SHELL } from "./ShellFixtures.ts";
import { applyRequests } from "./Update.ts";

const launched = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a80aa");

/** The live shell on the hero, told `requests`. */
const propsWith = (
  requests: ReadonlyArray<QueuedShellRequest>
): ShellProps => ({
  shell: Option.some(SHELL),
  route: AppRoute.Hero(),
  hasClient: true,
  isLive: true,
  defaults: Option.none(),
  draftProjectId: Option.none(),
  connection: { epoch: 1, state: ConnectionState.Live() },
  holdThread: Option.none(),
  openThread: Option.none(),
  requests,
});

const adopt = (seq: number): QueuedShellRequest => ({
  seq,
  request: ShellRequest.AdoptScratchThread({ threadId: launched }),
});

describe("the scratch overlay's launch", () => {
  it.effect(
    "is the overlay's thread when its ids arrive after the overlay closed",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(ShellNoDeps, propsWith([]));

        story
          .resolve(
            LoadScratch,
            Message.LoadedScratch({ threadId: Option.none() })
          )
          .resolve(ReadClock, Message.Ticked({ nowMs: 0 }))
          .resolve(DetectPlatform, Message.DetectedPlatform({ isMac: false }))
          .resolve(
            FetchPreviousThreads,
            Message.FailedPreviousThreads({ request: 1, message: "offline" })
          )
          .send(Message.ClickedScratchButton())
          .emitted(
            Events.ChangedScratch({ isOpen: true, threadId: Option.none() })
          )
          .send(Message.ClickedCloseScratch())
          .emitted(
            Events.ChangedScratch({ isOpen: false, threadId: Option.none() })
          )
          .props(propsWith([adopt(1)]))
          .send(Message.ChangedProps())
          .emitted(
            Events.ChangedScratch({
              isOpen: false,
              threadId: Option.some(launched),
            })
          )
          .expectHas(SaveScratch.make({ threadId: Option.some(launched) }));

        assert.deepStrictEqual(
          story.model.scratch.threadId,
          Option.some(launched)
        );

        story.resolve(SaveScratch, Message.CompletedSaveScratch());
      })
  );

  it("applies each request once, however often the props move", () => {
    const once = applyRequests(onProjectThread, [adopt(1)]);

    assert.deepStrictEqual(once.model.scratch.threadId, Option.some(launched));
    assert.strictEqual(once.model.requestSeq, 1);

    const forgotten = applyRequests(
      {
        ...once.model,
        scratch: { ...once.model.scratch, threadId: Option.none() },
      },
      [adopt(1)]
    );

    assert.isTrue(Option.isNone(forgotten.model.scratch.threadId));
    assert.lengthOf(forgotten.commands ?? [], 0);
  });

  it("lets a launch that did not start go", () => {
    const adopted = applyRequests(onProjectThread, [adopt(1)]).model;

    const dropped = applyRequests(adopted, [
      adopt(1),
      {
        seq: 2,
        request: ShellRequest.ForgetScratchLaunch({ threadId: launched }),
      },
    ]).model;

    assert.isTrue(Option.isNone(dropped.scratch.threadId));
    assert.strictEqual(dropped.requestSeq, 2);
  });
});
