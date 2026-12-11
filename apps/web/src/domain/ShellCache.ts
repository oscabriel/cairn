import { BrainId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import { KeyValueStore } from "effect/persistence";

import { BrainCatalog } from "./BrainCatalog.ts";
import { DeviceCacheStorage } from "./ClientStorage.ts";

export const SHELL_CACHE_MAX_AGE = Duration.hours(12);

export const SHELL_KEY_PREFIX = "shell:";

export const shellKeyOf = (brainId: BrainId): string =>
  `${SHELL_KEY_PREFIX}${brainId}`;

export const THREAD_KEY_PREFIX = "thread:";

export const THREAD_META_KEY_PREFIX = "thread-meta:";

export const threadKeyOf = (brainId: BrainId, threadId: ThreadId): string =>
  `${THREAD_KEY_PREFIX}${JSON.stringify([brainId, threadId])}`;

export const threadMetaKeyOf = (brainId: BrainId, threadId: ThreadId): string =>
  `${THREAD_META_KEY_PREFIX}${JSON.stringify([brainId, threadId])}`;

const brainThreadPrefixesOf = (brainId: BrainId): ReadonlyArray<string> => {
  const opened = `${JSON.stringify([brainId]).slice(0, -1)},`;

  return [
    `${THREAD_KEY_PREFIX}${opened}`,
    `${THREAD_META_KEY_PREFIX}${opened}`,
  ];
};

export const CachedShell = Schema.Struct({
  brainId: BrainId,
  sidebar: ShellSidebar,
  savedAt: Schema.Finite,
});

export type CachedShell = typeof CachedShell.Type;

export const isFreshShell = (shell: CachedShell, now: number): boolean =>
  now - shell.savedAt <= Duration.toMillis(SHELL_CACHE_MAX_AGE);

export class ShellCache extends Context.Service<
  ShellCache,
  {
    readonly shells: Effect.Effect<ReadonlyArray<CachedShell>>;
    keep(brainId: BrainId, sidebar: ShellSidebar): Effect.Effect<CachedShell>;
    forget(brainIds: ReadonlyArray<BrainId>): Effect.Effect<void>;
  }
>()("cairn/web/domain/ShellCache") {
  static readonly layerNoDeps = Layer.effect(
    ShellCache,
    Effect.gen(function* () {
      const raw = yield* KeyValueStore.KeyValueStore;
      const store = KeyValueStore.toSchemaStore(raw, CachedShell);
      const catalog = yield* BrainCatalog;

      const drop = (key: string) =>
        store
          .remove(key)
          .pipe(
            Effect.catchTag("KeyValueStoreError", (failed) =>
              Effect.logDebug(
                `ShellCache: ${key} was not removed (${failed.message})`
              )
            )
          );

      const dropThreadsOf = Effect.fnUntraced(function* (
        brainId: BrainId,
        kept: ReadonlyArray<ThreadId>
      ) {
        const prefixes = brainThreadPrefixesOf(brainId);
        const keep = new Set(
          kept.flatMap((threadId) => [
            threadKeyOf(brainId, threadId),
            threadMetaKeyOf(brainId, threadId),
          ])
        );
        const keys = yield* raw.keys.pipe(
          Effect.catchTag("KeyValueStoreError", (failed) =>
            Effect.as(
              Effect.logDebug(
                `ShellCache: the cached threads of ${brainId} were not listed (${failed.message})`
              ),
              []
            )
          )
        );

        yield* Effect.forEach(
          keys.filter(
            (key) =>
              prefixes.some((prefix) => key.startsWith(prefix)) &&
              !keep.has(key)
          ),
          drop,
          { discard: true }
        );
      });

      const shellAt = Effect.fnUntraced(
        function* (key: string, usable: (shell: CachedShell) => boolean) {
          const found = yield* store.get(key).pipe(
            Effect.map(Option.filter(usable)),
            Effect.catchTag("SchemaError", (failed) =>
              Effect.as(
                Effect.logDebug(
                  `ShellCache: ${key} did not decode (${failed.message})`
                ),
                Option.none<CachedShell>()
              )
            )
          );

          if (Option.isNone(found)) {
            yield* drop(key);
          }

          return found;
        },
        (effect, key) =>
          effect.pipe(
            Effect.catchTag("KeyValueStoreError", (failed) =>
              Effect.as(
                Effect.logDebug(
                  `ShellCache: ${key} was not read (${failed.message})`
                ),
                Option.none<CachedShell>()
              )
            )
          )
      );

      const shells = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const paired = new Set(
          (yield* catalog.list).map((entry) => entry.brainId)
        );
        const keys = yield* store.keys.pipe(
          Effect.catchTag("KeyValueStoreError", (failed) =>
            Effect.as(
              Effect.logDebug(
                `ShellCache: the cached shells were not listed (${failed.message})`
              ),
              []
            )
          )
        );
        const found = yield* Effect.forEach(
          keys.filter((key) => key.startsWith(SHELL_KEY_PREFIX)),
          (key) =>
            shellAt(
              key,
              (shell) => paired.has(shell.brainId) && isFreshShell(shell, now)
            ),
          { concurrency: "unbounded" }
        );

        return found.flatMap(Option.toArray);
      }).pipe(Effect.withSpan("ShellCache.shells"));

      const keep = Effect.fn("ShellCache.keep")(function* (
        brainId: BrainId,
        sidebar: ShellSidebar
      ) {
        const shell: CachedShell = {
          brainId,
          sidebar,
          savedAt: yield* Clock.currentTimeMillis,
        };

        yield* store.set(shellKeyOf(brainId), shell).pipe(
          Effect.catchTags({
            KeyValueStoreError: (failed) =>
              Effect.logDebug(
                `ShellCache: the shell of ${brainId} was not written (${failed.message})`
              ),
            SchemaError: (failed) =>
              Effect.logWarning(
                `ShellCache: the shell of ${brainId} did not encode (${failed.message})`
              ),
          })
        );
        yield* dropThreadsOf(
          brainId,
          sidebar.threads.map((thread) => thread.threadId)
        );

        return shell;
      });

      const forget = Effect.fn("ShellCache.forget")(function* (
        brainIds: ReadonlyArray<BrainId>
      ) {
        yield* Effect.forEach(
          brainIds,
          (brainId) =>
            Effect.andThen(
              drop(shellKeyOf(brainId)),
              dropThreadsOf(brainId, [])
            ),
          {
            discard: true,
          }
        );
      });

      return ShellCache.of({ shells, keep, forget });
    })
  );

  static readonly layer = ShellCache.layerNoDeps.pipe(
    Layer.provide(DeviceCacheStorage)
  );

  static readonly layerTest = ShellCache.layerNoDeps.pipe(
    Layer.provide(
      Layer.merge(KeyValueStore.layerMemory, BrainCatalog.layerTest)
    )
  );
}
