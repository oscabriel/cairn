import {
  Attachment,
  DiscardAttachment,
} from "@cairn/domain/aggregates/Attachment";
import { asSystem } from "@cairn/domain/AsSystem";
import { UNCLAIMED_TTL_MILLIS } from "@cairn/domain/AttachmentLimits";
import { AttachmentId } from "@cairn/domain/Ids";
import { AttachmentStore } from "@cairn/harness/attachments/AttachmentStore";
import {
  Clock,
  Duration,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export const ATTACHMENT_SWEEP_EVERY = Duration.hours(1);

export const SWEEP_ACTOR = "attachment-sweep";

const decodeAttachmentId = Schema.decodeUnknownOption(AttachmentId);

export interface SweepReport {
  readonly partials: number;
  readonly discarded: number;
  readonly removed: number;
}

export const sweepAttachments = Effect.fn("AttachmentSweep.sweep")(
  function* () {
    const store = yield* AttachmentStore;
    const access = yield* DomainAccess;
    const now = yield* Clock.currentTimeMillis;
    const partials = yield* store.sweepPartials(now);
    const stale = yield* store.storedBefore(now - UNCLAIMED_TTL_MILLIS);
    let discarded = 0;
    let removed = 0;

    for (const name of stale) {
      const id = decodeAttachmentId(name);

      if (Option.isNone(id)) {
        continue;
      }

      const outcome = yield* access.run(
        Effect.gen(function* () {
          const attachments = yield* Attachment;
          const state = yield* attachments.get(id.value);

          if (state._tag !== "Pending") {
            return state._tag === "Claimed" ? "kept" : "orphaned";
          }

          yield* attachments
            .send(new DiscardAttachment({ attachmentId: id.value }))
            .pipe(asSystem(SWEEP_ACTOR));

          return "discarded";
        })
      );

      if (outcome === "discarded") {
        discarded += 1;
      }

      if (outcome === "orphaned") {
        yield* store.remove(id.value);
        removed += 1;
      }
    }

    return { partials, discarded, removed } satisfies SweepReport;
  }
);

export const AttachmentSweep = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* AttachmentStore;
    const access = yield* DomainAccess;
    const pass = sweepAttachments().pipe(
      Effect.tap((report) =>
        report.partials + report.discarded + report.removed === 0
          ? Effect.void
          : Effect.logInfo("attachments swept").pipe(
              Effect.annotateLogs({ event: "attachment.swept", ...report })
            )
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("the attachment sweep failed", cause)
      ),
      Effect.provideService(AttachmentStore, store),
      Effect.provideService(DomainAccess, access)
    );

    yield* pass.pipe(
      Effect.repeat(Schedule.spaced(ATTACHMENT_SWEEP_EVERY)),
      Effect.forkScoped
    );
  })
);
