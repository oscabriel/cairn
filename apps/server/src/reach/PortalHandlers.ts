import {
  Conflict,
  Internal,
  InvalidInput,
  NotFound,
  Unavailable,
} from "@cairn/protocol/Errors";
import type { PortalInput } from "@cairn/protocol/Reach";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Layer } from "effect";

import { publicText } from "../rpc/PublicText.ts";
import type { PorchError } from "./PorchClient.ts";
import { Portals } from "./Portals.ts";
import type { PortalError } from "./Portals.ts";

type PortalPublicError =
  | Conflict
  | Internal
  | InvalidInput
  | NotFound
  | Unavailable;

export const publicPortalError = (error: PortalError): PortalPublicError => {
  const message = publicText(error.message);

  if (error.reason === "not-found") {
    return new NotFound({ message, resource: "portal", id: error.portal });
  }

  if (error.reason === "removed" || error.reason === "taken") {
    return new Conflict({ message, reason: "stale_state" });
  }

  if (error.reason === "limit") {
    return new Conflict({ message, reason: "limit_reached" });
  }

  if (error.reason === "bad-input") {
    return new InvalidInput({ message });
  }

  return error.reason === "unit"
    ? new Internal({ message })
    : new Unavailable({ message });
};

export const publicPorchError = (error: PorchError): PortalPublicError => {
  const message = publicText(error.message);

  return error.retryable
    ? new Unavailable({ message })
    : new Internal({ message });
};

const logFailure = (operation: string, portalId: string, message: string) =>
  Effect.logError("portal command failed").pipe(
    Effect.annotateLogs({
      event: "portal_command_failed",
      operation,
      portal: portalId,
      error: message,
    })
  );

const answer = (
  operation: string,
  portalId: string,
  command: Effect.Effect<unknown, PortalError | PorchError>
) =>
  command.pipe(
    Effect.asVoid,
    Effect.catchTags({
      PortalError: (error) =>
        (error.reason === "unit" || error.reason === "store"
          ? logFailure(operation, portalId, error.message)
          : Effect.void
        ).pipe(Effect.andThen(Effect.fail(publicPortalError(error)))),
      PorchError: (error) =>
        logFailure(operation, portalId, error.message).pipe(
          Effect.andThen(Effect.fail(publicPorchError(error)))
        ),
    })
  );

export const answerPortalClose = (
  portals: Portals["Service"],
  input: PortalInput
) => answer("close", input.portalId, portals.close(input.portalId));

export const answerPortalStart = (
  portals: Portals["Service"],
  input: PortalInput
) => answer("start", input.portalId, portals.start(input.portalId));

export const PortalHandlers = Layer.mergeAll(
  CairnRpcs.toLayerHandler(
    "portal.close",
    Portals.useSync((portals) => (input) => answerPortalClose(portals, input))
  ),
  CairnRpcs.toLayerHandler(
    "portal.start",
    Portals.useSync((portals) => (input) => answerPortalStart(portals, input))
  )
);
