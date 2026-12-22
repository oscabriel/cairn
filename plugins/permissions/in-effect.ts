import type {
  FacetHost,
  PiRoamPrincipal,
  ThingId,
} from "@earendil-works/pi-roam/v1";
import { allow, constant, deny } from "@earendil-works/pi-roam/v1";
import { callerKey, Gives } from "@earendil-works/pi-roam/v1/server";

import { InEffect, PermissionsKind } from "./contract.ts";

interface Given {
  readonly kind: string;
  readonly depth: number;
}

const nearestOf = (
  answers: Readonly<Record<string, Given>>
): ThingId | null => {
  const [nearest] = Object.entries(answers)
    .filter(([, { kind }]) => kind === PermissionsKind.name)
    .toSorted(([, one], [, other]) => one.depth - other.depth);

  return nearest === undefined ? null : (nearest[0] as ThingId);
};

export const serveInEffect = (host: FacetHost<PiRoamPrincipal>): void => {
  host.serve(
    InEffect,
    ({ session }, principal, _admitted, self) => ({
      thing: self.derive(
        [
          self.get(Gives, {
            workspace: session,
            callerKey: callerKey(principal),
          }).answers,
        ],
        ([answers]) => nearestOf(answers)
      ),
    }),
    {
      admit: ({ session }, principal) =>
        constant(
          principal.kind === "worker" && principal.session === session
            ? allow({})
            : deny("permissions: a session's own worker only")
        ),
    }
  );
};
