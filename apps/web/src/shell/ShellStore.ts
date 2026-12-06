import { shellCursor } from "@cairn/client-logic/ShellReducer";
import { ShellSnapshot } from "@cairn/protocol/Shell";
import type { ShellStreamItem } from "@cairn/protocol/Shell";
import { Effect, Option, Predicate, Schema } from "effect";

import type { CairnClient } from "../connection/Connection.ts";

export const BootData = Schema.Struct({
  shell: ShellSnapshot,
});

export type BootData = typeof BootData.Type;

export const BOOT_ELEMENT_ID = "cairn-boot";

const decodeBootJson = Schema.decodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(Schema.NullOr(BootData)))
);

export const readBootData: Effect.Effect<Option.Option<BootData>> = Effect.gen(
  function* () {
    const text = yield* Effect.sync(() =>
      Option.fromNullishOr(
        document.querySelector(`#${BOOT_ELEMENT_ID}`)?.textContent
      )
    );

    return yield* Option.match(text, {
      onNone: () => Effect.succeedNone,
      onSome: (json) => Effect.map(decodeBootJson(json), Option.fromNullOr),
    });
  }
).pipe(Effect.orElseSucceed(() => Option.none()));

export const subscribeShell = (
  client: CairnClient,
  shell: Option.Option<ShellSnapshot>
) =>
  client["shell.subscribe"]({
    afterSequence: shellCursor(shell),
    requestCompletionMarker: true,
  });

export const isCurrent = (item: ShellStreamItem): boolean =>
  Predicate.isTagged(item, "Snapshot") ||
  Predicate.isTagged(item, "Synchronized");
