import { ThreadId } from "@cairn/domain/Ids";
import { AttachmentRef } from "@cairn/domain/Types";
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect";
import { Command, UiSchema } from "effect/ui";

import { FileTarget } from "./FileLinks.ts";

export const PanelKeys = Schema.Literals(["page", "overlay", "off"]);

export type PanelKeys = typeof PanelKeys.Type;

export const ChangesFocus = Schema.Struct({
  scope: Schema.String,
  path: Schema.Option(Schema.String),
  request: Schema.String,
});

export type ChangesFocus = typeof ChangesFocus.Type;

export const PanelTab = UiSchema.TaggedEnum({
  Terminal: {},
  Work: {},
  Goal: {},
  File: { target: FileTarget, owner: Schema.Option(ThreadId) },
  Attachment: { attachment: AttachmentRef },
  Changes: {
    focus: Schema.Option(ChangesFocus),
    owner: Schema.Option(ThreadId),
  },
  Thread: { threadId: ThreadId, title: Schema.String },
  Details: {},
});

export type PanelTab = typeof PanelTab.Type;

export const PanelRequest = UiSchema.TaggedEnum({
  Open: { tab: PanelTab },
  Toggle: { tab: PanelTab },
  ToggleVisibility: {},
});

export type PanelRequest = typeof PanelRequest.Type;

interface AddressedRequest {
  readonly threadId: ThreadId;
  readonly request: PanelRequest;
}

export class PanelRequests extends Context.Service<
  PanelRequests,
  {
    publish(threadId: ThreadId, request: PanelRequest): Effect.Effect<void>;
    requests(threadId: ThreadId): Stream.Stream<PanelRequest>;
  }
>()("cairn/web/features/thread/PanelRequests") {
  static readonly layer = Layer.effect(
    PanelRequests,
    Effect.gen(function* () {
      const hub = yield* PubSub.unbounded<AddressedRequest>();

      const publish = Effect.fn("PanelRequests.publish")(function* (
        threadId: ThreadId,
        request: PanelRequest
      ) {
        yield* PubSub.publish(hub, { threadId, request });
      });

      const requests = (threadId: ThreadId): Stream.Stream<PanelRequest> =>
        Stream.fromPubSub(hub).pipe(
          Stream.filter((addressed) => addressed.threadId === threadId),
          Stream.map((addressed) => addressed.request)
        );

      return PanelRequests.of({ publish, requests });
    })
  );
}

export class RequestPanel extends Command.Service<RequestPanel>()(
  "cairn/web/RequestPanel",
  { args: { threadId: ThreadId, request: PanelRequest } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const requests = yield* PanelRequests;

      return ({ threadId, request }) => requests.publish(threadId, request);
    })
  );
}
