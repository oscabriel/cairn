import {
  Attachment,
  RegisterAttachment,
} from "@cairn/domain/aggregates/Attachment";
import type { AttachmentClaim } from "@cairn/domain/aggregates/Attachment";
import { NOTHING_PREPARED } from "@cairn/domain/Types";
import type { AttachmentRef } from "@cairn/domain/Types";
import {
  HtmlRenderError,
  HtmlRenderRegistrar,
} from "@cairn/harness/html/HtmlRender";
import { Effect, Layer, Option } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export const HtmlRenderRegistrarLive = Layer.effect(
  HtmlRenderRegistrar,
  Effect.gen(function* () {
    const access = yield* DomainAccess;

    const register = (ref: AttachmentRef, claim: AttachmentClaim) =>
      access
        .run(
          Effect.gen(function* () {
            const attachments = yield* Attachment;

            yield* attachments.send(
              new RegisterAttachment({
                ref,
                preparation: NOTHING_PREPARED,
                claim: Option.some(claim),
              })
            );
          })
        )
        .pipe(
          Effect.mapError(
            (failure) =>
              new HtmlRenderError({
                message: `The page was stored but could not be recorded for this thread (${failure._tag}). Try html_render again.`,
              })
          )
        );

    return HtmlRenderRegistrar.of({ register });
  })
);
