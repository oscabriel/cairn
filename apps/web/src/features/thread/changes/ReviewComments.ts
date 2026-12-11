import { ThreadId } from "@cairn/domain/Ids";
import {
  Context,
  Effect,
  HashMap,
  Layer,
  Option,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { Command, UiSchema } from "effect/ui";

import {
  ComposerInbox,
  threadComposerScope,
} from "../../../domain/ComposerInbox.ts";
import {
  DiffComment,
  reviewInsert,
  withComment,
  withoutComment,
} from "./DiffComments.ts";

export const ReviewChange = UiSchema.TaggedEnum({
  Added: { comment: DiffComment },
  Removed: { id: Schema.String },
  Sent: {},
});

export type ReviewChange = typeof ReviewChange.Type;

type Held = HashMap.HashMap<ThreadId, ReadonlyArray<DiffComment>>;

const heldFor = (held: Held, threadId: ThreadId): ReadonlyArray<DiffComment> =>
  Option.getOrElse(HashMap.get(held, threadId), () => []);

export class ReviewComments extends Context.Service<
  ReviewComments,
  {
    change(threadId: ThreadId, change: ReviewChange): Effect.Effect<void>;
    comments(threadId: ThreadId): Stream.Stream<ReadonlyArray<DiffComment>>;
  }
>()("cairn/web/features/thread/changes/ReviewComments") {
  static readonly layer = Layer.effect(
    ReviewComments,
    Effect.gen(function* () {
      const inbox = yield* ComposerInbox;
      const held = yield* SubscriptionRef.make<Held>(HashMap.empty());

      const change = Effect.fn("ReviewComments.change")(function* (
        threadId: ThreadId,
        next: ReviewChange
      ) {
        const sent = yield* SubscriptionRef.modify(held, (all) => {
          const current = heldFor(all, threadId);

          return ReviewChange.match(next, {
            Added: ({ comment }) =>
              [
                [],
                HashMap.set(all, threadId, withComment(current, comment)),
              ] as const,
            Removed: ({ id }) =>
              [
                [],
                HashMap.set(all, threadId, withoutComment(current, id)),
              ] as const,
            Sent: () => [current, HashMap.remove(all, threadId)] as const,
          });
        });

        if (sent.length > 0) {
          yield* inbox.publish(
            threadComposerScope(threadId),
            reviewInsert(sent)
          );
        }
      });

      const comments = (threadId: ThreadId) =>
        SubscriptionRef.changes(held).pipe(
          Stream.map((all) => heldFor(all, threadId)),
          Stream.changes
        );

      return ReviewComments.of({ change, comments });
    })
  );
}

export class ChangeReviewComments extends Command.Service<ChangeReviewComments>()(
  "cairn/web/ChangeReviewComments",
  { args: { threadId: ThreadId, change: ReviewChange } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const review = yield* ReviewComments;

      return ({ change, threadId }) => review.change(threadId, change);
    })
  );
}
