import type {
  Ctx,
  PersonId,
  PiRoamPrincipal,
  SignInId,
} from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";

import { everyRow } from "./pages.ts";

export const isKeptSignIn = async (
  person: PersonId,
  signIn: SignInId,
  ctx: Ctx<PiRoamPrincipal>
): Promise<boolean> => {
  const signIns = await ctx.get(SignIns, {});
  const rows = await everyRow(signIns.rows.ofPersonByLastUse, { person }, ctx);

  return rows.some((row) => row.signIn === signIn);
};
