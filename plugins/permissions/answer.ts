import type { Context, RequestId } from "@earendil-works/pi-roam/v1";
import type { HookApi } from "@earendil-works/pi-roam/v1/worker";
import { RequestSettled } from "@earendil-works/pi-roam/v1/worker";

import { permissionsPlugin } from "./plugin.ts";

const ANSWERED_AT = permissionsPlugin.id("answered-at");

export const UNKNOWN = "unknown" as const;

const LOOK_AGAIN_MS = 500;

const LOST_AFTER_MS = 10_000;

const LOST =
  "The question about this call was closed and its answer never arrived, so this did not run. Make the call again.";

export const waitForAnswer = async (
  { request, status }: { readonly request: RequestId; readonly status: string },
  api: HookApi,
  context: Context
) => {
  if (status === "open") {
    return { sleep: { signals: [RequestSettled.key(request)] } };
  }

  if (status === UNKNOWN) {
    return { sleep: { until: api.now() + LOOK_AGAIN_MS } };
  }

  const since = await api.memo<number>(ANSWERED_AT, api.now(), context);

  return api.now() - since > LOST_AFTER_MS
    ? { block: LOST }
    : { sleep: { until: api.now() + LOOK_AGAIN_MS } };
};
