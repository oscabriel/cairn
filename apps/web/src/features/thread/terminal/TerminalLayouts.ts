import type { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, Option, Schema, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Subscription } from "effect/ui";

import { ClientStorage } from "../../../domain/ClientStorage.ts";
import { TerminalNumber } from "./TerminalWire.ts";

export const TERMINAL_LAYOUTS_KEY = "cairn:terminal-drawers";

export const REMEMBERED_DRAWERS = 50;

export const DEFAULT_DRAWER_HEIGHT = 280;

export const MIN_DRAWER_HEIGHT = 120;

export const MAX_DRAWER_HEIGHT = 900;

export const DrawerLayout = Schema.Struct({
  open: Schema.Boolean,
  tabs: Schema.Array(TerminalNumber),
  active: Schema.Option(TerminalNumber),
  height: Schema.Finite,
});

export type DrawerLayout = typeof DrawerLayout.Type;

export const CLOSED_DRAWER: DrawerLayout = {
  open: false,
  tabs: [],
  active: Option.none(),
  height: DEFAULT_DRAWER_HEIGHT,
};

const RememberedDrawer = Schema.Struct({
  key: Schema.String,
  layout: DrawerLayout,
});

const StoredLayouts = Schema.Array(RememberedDrawer);

type StoredLayouts = typeof StoredLayouts.Type;

export const clampedHeight = (height: number): number =>
  Math.round(Math.min(MAX_DRAWER_HEIGHT, Math.max(MIN_DRAWER_HEIGHT, height)));

const drawerKeyOf = (brainId: BrainId, threadId: ThreadId): string =>
  `${brainId}\n${threadId}`;

export const keptLayouts = (
  held: StoredLayouts,
  key: string,
  layout: DrawerLayout
): StoredLayouts =>
  [...held.filter((entry) => entry.key !== key), { key, layout }].slice(
    -REMEMBERED_DRAWERS
  );

export class TerminalLayouts extends Context.Service<
  TerminalLayouts,
  {
    recall(
      brainId: BrainId,
      threadId: ThreadId
    ): Effect.Effect<Option.Option<DrawerLayout>>;
    keep(
      brainId: BrainId,
      threadId: ThreadId,
      layout: DrawerLayout
    ): Effect.Effect<void>;
  }
>()("cairn/web/features/thread/terminal/TerminalLayouts") {
  static readonly layerNoDeps = Layer.effect(
    TerminalLayouts,
    Effect.gen(function* () {
      const store = KeyValueStore.toSchemaStore(
        yield* KeyValueStore.KeyValueStore,
        StoredLayouts
      );

      const read = store.get(TERMINAL_LAYOUTS_KEY).pipe(
        Effect.map(Option.getOrElse((): StoredLayouts => [])),
        Effect.catchTags({
          KeyValueStoreError: () => Effect.succeed<StoredLayouts>([]),
          SchemaError: () => Effect.succeed<StoredLayouts>([]),
        })
      );

      const recall = Effect.fn("TerminalLayouts.recall")(function* (
        brainId: BrainId,
        threadId: ThreadId
      ) {
        const key = drawerKeyOf(brainId, threadId);
        const held = yield* read;

        return Option.map(
          Option.fromUndefinedOr(held.find((entry) => entry.key === key)),
          (entry) => entry.layout
        );
      });

      const keep = Effect.fn("TerminalLayouts.keep")(function* (
        brainId: BrainId,
        threadId: ThreadId,
        layout: DrawerLayout
      ) {
        const held = yield* read;

        yield* store
          .set(
            TERMINAL_LAYOUTS_KEY,
            keptLayouts(held, drawerKeyOf(brainId, threadId), layout)
          )
          .pipe(
            Effect.catchTags({
              KeyValueStoreError: () =>
                Effect.logWarning(
                  "TerminalLayouts: the terminal drawer's layout was not saved"
                ),
              SchemaError: () =>
                Effect.logWarning(
                  "TerminalLayouts: the terminal drawer's layout did not encode"
                ),
            })
          );
      });

      return TerminalLayouts.of({ recall, keep });
    })
  );

  static readonly layer = TerminalLayouts.layerNoDeps.pipe(
    Layer.provide(ClientStorage)
  );

  static readonly layerTest = TerminalLayouts.layerNoDeps.pipe(
    Layer.provide(KeyValueStore.layerMemory)
  );
}

export const recallDrawer = <Msg>(
  brainId: BrainId,
  threadId: ThreadId,
  toMessage: (layout: Option.Option<DrawerLayout>) => Msg
) =>
  Subscription.make("terminal-drawer-recall", [brainId, threadId], () =>
    Stream.fromEffect(
      TerminalLayouts.use((layouts) => layouts.recall(brainId, threadId))
    ).pipe(Stream.map(toMessage))
  );

export const keepDrawer = (
  brainId: BrainId,
  threadId: ThreadId,
  layout: DrawerLayout
) =>
  Subscription.make(
    "terminal-drawer-keep",
    [
      brainId,
      threadId,
      layout.open ? "open" : "closed",
      layout.tabs.join(","),
      Option.getOrElse(layout.active, () => 0),
      layout.height,
    ],
    () =>
      Stream.fromEffect(
        TerminalLayouts.use((layouts) =>
          layouts.keep(brainId, threadId, layout)
        )
      ).pipe(Stream.drain)
  );
