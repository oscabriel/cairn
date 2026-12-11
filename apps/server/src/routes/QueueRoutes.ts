import { ThreadId } from "@cairn/domain/Ids";
import { MESSAGE_TEXT_MAX_LENGTH, NonNegativeInt } from "@cairn/domain/Types";
import type { PiDurableError } from "@cairn/harness/pi/Durable";
import type { QueueItemGone } from "@cairn/harness/pi/InboxQueue";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import type { ThreadNotOpen } from "@cairn/harness/pi/PiHarness";
import { piSubmissionId } from "@cairn/harness/pi/PiIds";
import { Effect, Option, Result, Schema } from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { actorOf } from "./Guard.ts";
import { json, notFound, readBody, refuse } from "./Http.ts";
import type { Request, Response, Route, RouteEffect } from "./Http.ts";
import { guardThreadWith } from "./ThreadAccess.ts";

export const QUEUE_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/queue(?:\/(?<item>\d+))?$/u;

export const QueueItemChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("steer") }),
  Schema.Struct({ action: Schema.Literal("remove") }),
  Schema.Struct({ action: Schema.Literal("edit"), text: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("move"),
    before: Schema.OptionFromNullOr(NonNegativeInt),
  }),
]);

export type QueueItemChange = typeof QueueItemChange.Type;

export const QueueChange = Schema.Struct({
  action: Schema.Literal("remove_all"),
});

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const decodedSegment = (raw: string): Option.Option<string> =>
  Option.liftThrowable(() => decodeURIComponent(raw))();

const characterCount = (count: number): string => count.toLocaleString("en-US");

const QUEUE_REFUSED = refuse(
  400,
  "bad_request",
  'Send { action: "steer" }, { action: "remove" }, { action: "edit", text } or { action: "move", before } for a queued message, or { action: "remove_all" } for the whole queue.'
);

export const goneRefusal = (gone: QueueItemGone): Response => {
  if (gone === "not_found") {
    return refuse(
      404,
      "not_found",
      "This thread has no such queued message. Reload the thread to see its queue."
    );
  }

  return gone === "already_placed"
    ? refuse(
        409,
        "queue_item_placed",
        "This message has already reached the model, so it can no longer be changed."
      )
    : refuse(
        409,
        "queue_item_gone",
        "This message has already left the queue, so nothing changed."
      );
};

const editTooLong = (length: number): Response =>
  refuse(
    400,
    "message_too_long",
    `This edit has ${characterCount(length)} characters, over the ${characterCount(MESSAGE_TEXT_MAX_LENGTH)} a message may hold, so the queued message was not changed. Shorten it.`
  );

const changed = (outcome: string): Response => json({ outcome });

export const makeQueueRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const pi = yield* PiHarness;

  const guardThread = guardThreadWith(access);

  const applyChange = Effect.fn("QueueRoutes.applyChange")(function* (
    threadId: ThreadId,
    item: number,
    change: QueueItemChange
  ) {
    const id = piSubmissionId(item);

    if (Option.isNone(id)) {
      return goneRefusal("not_found");
    }

    if (change.action === "steer") {
      const outcome = yield* pi.promoteQueued(threadId, id.value);

      if (outcome === "promoted") {
        return changed("steered");
      }

      return outcome === "idle"
        ? refuse(
            409,
            "queue_held",
            "This thread is not running, so there is no turn to steer this message into. Resume the queue to send it."
          )
        : goneRefusal(outcome);
    }

    if (change.action === "remove") {
      const outcome = yield* pi.withdrawQueued(threadId, id.value);

      return outcome === "aborted" ? changed("removed") : goneRefusal(outcome);
    }

    if (change.action === "edit") {
      if (change.text.length > MESSAGE_TEXT_MAX_LENGTH) {
        return editTooLong(change.text.length);
      }

      const outcome = yield* pi.editQueued(threadId, id.value, change.text);

      if (outcome === "edited") {
        return changed("edited");
      }

      if (outcome === "not_user") {
        return refuse(
          409,
          "queue_item_not_editable",
          "Only your own queued messages can be edited. Remove this one instead."
        );
      }

      return outcome === "empty"
        ? refuse(
            400,
            "empty_message",
            "A queued message needs text or a file, so it was not emptied. Remove it instead."
          )
        : goneRefusal(outcome);
    }

    const before = Option.flatMap(change.before, piSubmissionId);
    const outcome = yield* pi.moveQueued(threadId, id.value, before);

    if (outcome === "moved" || outcome === "unchanged") {
      return changed(outcome);
    }

    if (outcome === "target_not_queued") {
      return refuse(
        409,
        "queue_item_gone",
        "The message it was to move before has already left the queue, so nothing moved."
      );
    }

    return outcome === "brain_in_tail"
      ? refuse(
          409,
          "queue_move_refused",
          "Only your own messages move, and this move would change where a brain input or a note waits, so nothing moved."
        )
      : goneRefusal(outcome);
  });

  const removeAll = Effect.fn("QueueRoutes.removeAll")(function* (
    threadId: ThreadId
  ) {
    const rows = yield* pi.listQueued(threadId);
    const outcomes = yield* Effect.forEach(rows, (row) =>
      Option.match(piSubmissionId(row.submissionId), {
        onNone: () => Effect.succeed("not_found" as const),
        onSome: (id) => pi.withdrawQueued(threadId, id),
      })
    );

    return json({
      removed: outcomes.filter((outcome) => outcome === "aborted").length,
    });
  });

  const guarded = <S extends Schema.Top & { readonly DecodingServices: never }>(
    request: Request,
    threadId: ThreadId,
    schema: S,
    use: (
      body: S["Type"]
    ) => Effect.Effect<Response, ThreadNotOpen | PiDurableError>
  ): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, schema);

      if (Option.isNone(body)) {
        return QUEUE_REFUSED;
      }

      return yield* guardThread(actor.success, threadId, () =>
        use(body.value).pipe(
          Effect.catchTag("ThreadNotOpen", () =>
            Effect.succeed(
              refuse(409, "thread_not_open", "This thread has not started yet.")
            )
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not change a thread's queue", cause).pipe(
              Effect.as(refuse(500, "queue_failed"))
            )
          )
        )
      );
    });

  const handle: Route = (request, path) => {
    const groups = QUEUE_ROUTE.exec(path)?.groups;

    if (groups === undefined || request.method !== "POST") {
      return Option.none();
    }

    const threadId = Option.flatMap(
      Option.flatMap(Option.fromNullishOr(groups.threadId), decodedSegment),
      decodeThreadId
    );

    if (Option.isNone(threadId)) {
      return Option.some(Effect.succeed(notFound()));
    }

    return Option.some(
      Option.match(Option.fromNullishOr(groups.item), {
        onNone: () =>
          guarded(request, threadId.value, QueueChange, () =>
            removeAll(threadId.value)
          ),
        onSome: (item) =>
          guarded(request, threadId.value, QueueItemChange, (change) =>
            applyChange(threadId.value, Number(item), change)
          ),
      })
    );
  };

  return handle;
});
