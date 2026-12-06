import { createHash } from "node:crypto";

import type { Message } from "@earendil-works/pi-ai";
import {
  defineExtension,
  GenerationTask,
  hook,
} from "@earendil-works/pi-durable";
import { Context, Effect, FiberSet, Layer, Predicate } from "effect";

import type { CairnExtension } from "../brain/Extensions.ts";

export const PROVIDER_REQUEST_ORDER = 750;

export interface RequestImage {
  readonly mimeType: string;
  readonly base64Chars: number;
  readonly sha256: string;
}

export const requestImages = (
  messages: ReadonlyArray<Message>
): ReadonlyArray<RequestImage> => {
  const user = messages.findLast((message) => message.role === "user");

  if (user === undefined || Predicate.isString(user.content)) {
    return [];
  }

  return user.content.flatMap((part) =>
    part.type === "image"
      ? [
          {
            mimeType: part.mimeType,
            base64Chars: part.data.length,
            sha256: createHash("sha256").update(part.data).digest("hex"),
          },
        ]
      : []
  );
};

export interface ProviderRequestIdentity {
  readonly name: string;
  readonly order: number;
}

const PRODUCTION: ProviderRequestIdentity = {
  name: "cairn-provider-request-log",
  order: PROVIDER_REQUEST_ORDER,
};

export const providerRequestExtension = Effect.fn(
  "ProviderRequestLog.extension"
)(function* (identity: ProviderRequestIdentity = PRODUCTION) {
  const run = yield* FiberSet.makeRuntime();

  const logged = hook(GenerationTask, {
    beforeRequest: (request, api) => {
      const images = requestImages(request.messages);

      if (images.length > 0) {
        run(
          Effect.logInfo("provider request with images").pipe(
            Effect.annotateLogs({
              event: "provider.request",
              conversationId: api.conversationId,
              taskId: api.taskId,
              images,
            })
          )
        );
      }
    },
  });

  return {
    order: identity.order,
    extension: defineExtension({ name: identity.name, hooks: [logged] }),
  } satisfies CairnExtension;
});

export class ProviderRequestLog extends Context.Service<
  ProviderRequestLog,
  { readonly extension: CairnExtension }
>()("cairn/server/attachments/ProviderRequestExtension/ProviderRequestLog") {
  static readonly layer = Layer.effect(
    ProviderRequestLog,
    Effect.map(providerRequestExtension(), (extension) =>
      ProviderRequestLog.of({ extension })
    )
  );
}
