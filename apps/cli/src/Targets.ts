import { Effect, Option } from "effect";

import { optionOf } from "./Args.ts";
import type { ParsedArgs } from "./Args.ts";
import type { BrainTarget } from "./BrainClient.ts";
import { HostsStore, trimUrl } from "./HostsStore.ts";
import type { HostEntry } from "./HostsStore.ts";

export const TARGET_OPTIONS: ReadonlyArray<string> = [
  "url",
  "host",
  "config-dir",
];

export interface ResolvedTarget {
  readonly label: string;
  readonly target: BrainTarget;
  readonly host: Option.Option<HostEntry>;
}

export const resolveTarget = Effect.fn("Targets.resolveTarget")(function* (
  parsed: ParsedArgs
) {
  const url = optionOf(parsed, "url");

  if (Option.isSome(url)) {
    return {
      label: trimUrl(url.value),
      target: { url: trimUrl(url.value), token: Option.none() },
      host: Option.none(),
    } satisfies ResolvedTarget;
  }

  const store = yield* HostsStore;
  const host = yield* store.target(optionOf(parsed, "host"));
  const token = yield* store.token(host.brainId);

  return {
    label: host.name,
    target: { url: host.url, token },
    host: Option.some(host),
  } satisfies ResolvedTarget;
});
