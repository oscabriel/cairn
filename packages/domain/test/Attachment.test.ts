import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import {
  Attachment,
  AttachmentAlreadyClaimed,
  AttachmentAlreadyExists,
  AttachmentClaimed,
  AttachmentDiscarded,
  AttachmentNotFound,
  AttachmentNotPending,
  AttachmentRegistered,
  ClaimAttachment,
  DiscardAttachment,
  RegisterAttachment,
} from "../src/aggregates/Attachment.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import { AttachmentId } from "../src/Ids.ts";
import { RequestId } from "../src/Ports.ts";
import { NOTHING_PREPARED, Workspace } from "../src/Types.ts";
import type { AttachmentRef } from "../src/Types.ts";
import { deviceActor, peerActor, STORY_START, T1, T2 } from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const ID = AttachmentId.make("att-1");

const R1 = RequestId.make("msg-1");

const R2 = RequestId.make("msg-2");

const ref: AttachmentRef = {
  id: ID,
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 12,
  kind: "text",
  sha256: "a".repeat(64),
};

const preparation = { ...NOTHING_PREPARED, textChars: Option.some(12) };

const attachment = Attachment.ref(ID);

const register = new RegisterAttachment({
  ref,
  preparation,
  claim: Option.none(),
});

const registered = new AttachmentRegistered({ ref, preparation });

const claimFor = (threadId: typeof T1, requestId: typeof R1) =>
  new ClaimAttachment({ attachmentId: ID, threadId, requestId });

const asDevice = Story.provide(CurrentActor, deviceActor);

const asPeer = Story.provide(CurrentActor, peerActor);

describe(Attachment, () => {
  it.effect(
    "registers an upload once, and the same upload again is a no-op",
    () => {
      const { story } = cairnStory();

      return story(
        Story.when(register),
        committed(attachment, registered),
        Story.state(attachment, (state) => {
          expect(state._tag === "Pending" && state.registeredAt).toStrictEqual(
            STORY_START
          );
        }),
        Story.when(register),
        committed(attachment),
        Story.when(
          new RegisterAttachment({
            ref: { ...ref, sha256: "b".repeat(64) },
            preparation,
            claim: Option.none(),
          })
        ),
        Story.rejected(new AttachmentAlreadyExists({ attachmentId: ID }))
      ).pipe(withFrozenClock);
    }
  );

  it.effect("registers an attachment already claimed for a thread", () => {
    const { story } = cairnStory();

    return story(
      Story.when(
        new RegisterAttachment({
          ref: { ...ref, kind: "html", mimeType: "text/html" },
          preparation,
          claim: Option.some({ threadId: T1, requestId: R1 }),
        })
      ),
      committed(
        attachment,
        new AttachmentRegistered({
          ref: { ...ref, kind: "html", mimeType: "text/html" },
          preparation,
        }),
        new AttachmentClaimed({ threadId: T1, requestId: R1 })
      ),
      Story.state(attachment, (state) => {
        expect(state._tag === "Claimed" && state.threadId).toBe(T1);
      })
    ).pipe(withFrozenClock);
  });

  it.effect(
    "claims for one thread, answers a resend from that thread, and refuses another thread",
    () => {
      const { story } = cairnStory();

      return story(
        Story.given(attachment, registered),
        Story.when(claimFor(T1, R1)),
        committed(
          attachment,
          new AttachmentClaimed({ threadId: T1, requestId: R1 })
        ),
        Story.when(claimFor(T1, R1)),
        committed(attachment),
        Story.when(claimFor(T1, R2)),
        committed(attachment),
        Story.when(claimFor(T2, R1)),
        Story.rejected(new AttachmentAlreadyClaimed({ attachmentId: ID })),
        Story.state(attachment, (state) => {
          expect(
            state._tag === "Claimed" && [state.threadId, state.requestId]
          ).toStrictEqual([T1, R1]);
        })
      ).pipe(withFrozenClock);
    }
  );

  it.effect("refuses to claim an attachment that was never uploaded", () => {
    const { story } = cairnStory();

    return story(
      Story.when(claimFor(T1, R1)),
      Story.rejected(new AttachmentNotFound({ attachmentId: ID }))
    ).pipe(withFrozenClock);
  });

  it.effect("lets a pending attachment expire after a day unclaimed", () => {
    const { story } = cairnStory();

    return story(
      Story.given(attachment, registered),
      Story.advance("23 hours"),
      Story.when(claimFor(T1, R1)),
      committed(
        attachment,
        new AttachmentClaimed({ threadId: T1, requestId: R1 })
      ),
      Story.given(Attachment.ref(AttachmentId.make("att-2")), registered),
      Story.advance("1 day"),
      Story.when(
        new ClaimAttachment({
          attachmentId: AttachmentId.make("att-2"),
          threadId: T1,
          requestId: R1,
        })
      ),
      Story.rejected(
        new AttachmentNotFound({ attachmentId: AttachmentId.make("att-2") })
      )
    ).pipe(withFrozenClock);
  });

  it.effect(
    "discards a pending attachment once, and refuses a claimed one",
    () => {
      const { story } = cairnStory();

      return story(
        asDevice,
        Story.given(attachment, registered),
        Story.when(new DiscardAttachment({ attachmentId: ID })),
        committed(attachment, new AttachmentDiscarded({})),
        Story.when(new DiscardAttachment({ attachmentId: ID })),
        committed(attachment),
        Story.when(claimFor(T1, R1)),
        Story.rejected(new AttachmentNotFound({ attachmentId: ID })),
        Story.given(
          Attachment.ref(AttachmentId.make("att-3")),
          new AttachmentRegistered({
            ref: { ...ref, id: AttachmentId.make("att-3") },
            preparation,
          }),
          new AttachmentClaimed({ threadId: T1, requestId: R1 })
        ),
        Story.when(
          new DiscardAttachment({ attachmentId: AttachmentId.make("att-3") })
        ),
        Story.rejected(
          new AttachmentNotPending({
            attachmentId: AttachmentId.make("att-3"),
          })
        ),
        Story.when(
          new DiscardAttachment({ attachmentId: AttachmentId.make("att-4") })
        ),
        Story.rejected(
          new AttachmentNotFound({ attachmentId: AttachmentId.make("att-4") })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect("refuses a peer brain's discard", () => {
    const { story } = cairnStory();

    return story(
      asPeer,
      Story.given(attachment, registered),
      Story.when(new DiscardAttachment({ attachmentId: ID })),
      Story.rejected(new Forbidden({ reason: "peer_scope" }))
    ).pipe(withFrozenClock);
  });

  it.effect("removes a discarded attachment's files", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(attachment, registered),
        Story.when(new DiscardAttachment({ attachmentId: ID })),
        committed(attachment, new AttachmentDiscarded({}))
      ).pipe(withFrozenClock);

      expect(ports.callsOf("RemoveAttachment")).toStrictEqual([
        { _tag: "RemoveAttachment", attachmentId: ID },
      ]);
    })
  );
});

describe("a project checkout's folder", () => {
  const decodeWorkspace = Schema.decodeUnknownSync(Workspace);
  const encodeWorkspace = Schema.encodeSync(Workspace);

  it("reads a checkout recorded before the folder was kept as none", () => {
    expect(
      decodeWorkspace({ _tag: "ProjectCheckout", branch: "main" })
    ).toStrictEqual({
      _tag: "ProjectCheckout",
      branch: Option.some("main"),
      path: Option.none(),
    });
  });

  it("keeps the folder of a checkout recorded with one", () => {
    const workspace: Workspace = {
      _tag: "ProjectCheckout",
      branch: Option.none(),
      path: Option.some("/srv/cairn"),
    };

    expect(decodeWorkspace(encodeWorkspace(workspace))).toStrictEqual(
      workspace
    );
    expect(
      encodeWorkspace({ ...workspace, path: Option.none() })
    ).toStrictEqual({ _tag: "ProjectCheckout", branch: null, path: null });
  });
});
