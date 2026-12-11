import { BRAIN_KEY, BrainId } from "@cairn/domain/Ids";
import { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import {
  Array as Arr,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CachedShell, ShellCache } from "../../domain/ShellCache.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import type { ConnectionState } from "../../queries/ConnectionSupervisor.ts";

export const KEEP_INTERVAL = Duration.seconds(1);

export const CATCHING_UP = "Catching up";

export const READ_ONLY = "Read only";

export const cachedMarkOf = (state: Option.Option<ConnectionState>): string =>
  Option.contains(state, "offline") ? READ_ONLY : CATCHING_UP;

export const CachedShellsMessage = UiSchema.TaggedEnum({
  LoadedShells: { shells: Schema.Array(CachedShell) },
  KeptShell: { shell: CachedShell },
  ForgotShells: { brainIds: Schema.Array(BrainId) },
});

export type CachedShellsMessage = typeof CachedShellsMessage.Type;

export const CachedShells = Component.sharedKey({
  name: "CachedShells",
  schema: Schema.Array(CachedShell),
  message: CachedShellsMessage,
  receives: ["LoadedShells", "KeptShell", "ForgotShells"],
});

export const cachedSidebarOf = (
  shells: ReadonlyArray<CachedShell> | undefined,
  brainId: BrainId
): Option.Option<ShellSidebar> =>
  Option.map(
    Option.fromUndefinedOr(shells?.find((shell) => shell.brainId === brainId)),
    (shell) => shell.sidebar
  );

export const withShell = (
  shells: ReadonlyArray<CachedShell>,
  shell: CachedShell
): ReadonlyArray<CachedShell> => {
  const known = shells.find((held) => held.brainId === shell.brainId);

  if (known !== undefined && known.savedAt > shell.savedAt) {
    return shells;
  }

  return [...shells.filter((held) => held.brainId !== shell.brainId), shell];
};

export const withoutShells = (
  shells: ReadonlyArray<CachedShell>,
  brainIds: ReadonlyArray<BrainId>
): ReadonlyArray<CachedShell> =>
  shells.filter((shell) => !brainIds.includes(shell.brainId));

export class LoadCachedShells extends Command.Service<LoadCachedShells>()(
  "cairn/web/LoadCachedShells",
  { success: Schema.Array(CachedShell) }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const cache = yield* ShellCache;

      return () => cache.shells;
    })
  );
}

export const makeKeepShell = Effect.gen(function* () {
  const cache = yield* ShellCache;

  return Effect.fn("KeepShell.keep")(function* ({
    brainId,
    sidebar,
  }: {
    readonly brainId: BrainId;
    readonly sidebar: ShellSidebar;
  }) {
    const shell = yield* cache.keep(brainId, sidebar);

    yield* Effect.sleep(KEEP_INTERVAL);

    return shell;
  });
});

export class KeepShell extends Command.Service<KeepShell>()(
  "cairn/web/KeepShell",
  {
    args: { brainId: BrainId, sidebar: ShellSidebar },
    success: CachedShell,
    mode: "queue",
  }
) {
  static readonly layer = this.toLayer(makeKeepShell);
}

export class ForgetShells extends Command.Service<ForgetShells>()(
  "cairn/web/ForgetShells",
  { args: { brainIds: Schema.Array(BrainId) }, mode: "queue" }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const cache = yield* ShellCache;

      return ({ brainIds }) => cache.forget(brainIds);
    })
  );
}

export const shellCacheCommands = Layer.mergeAll(
  LoadCachedShells.layer,
  KeepShell.layer,
  ForgetShells.layer
).pipe(Layer.provide(ShellCache.layer));

export const ShellCacheOwnerModel = Schema.Struct({
  shells: Schema.Array(CachedShell),
});

export type ShellCacheOwnerModel = typeof ShellCacheOwnerModel.Type;

export const ShellCacheOwner = Html.component({
  name: "CachedShells",
  model: ShellCacheOwnerModel,
  message: CachedShellsMessage,
  shares: {
    key: CachedShells,
    value: ({ model }) => model.shells,
    schema: Schema.Array(CachedShell),
    receives: ["LoadedShells", "KeptShell", "ForgotShells"],
  },
}).make({
  init: () => ({ shells: [] }),
  update: {
    LoadedShells: ($, { shells }) =>
      $.evolve({ shells: Arr.reduce(shells, $.model.shells, withShell) }),
    KeptShell: ($, { shell }) =>
      $.evolve({ shells: withShell($.model.shells, shell) }),
    ForgotShells: ($, { brainIds }) =>
      $.evolve({ shells: withoutShells($.model.shells, brainIds) }),
  },
  parts: (_p, model) => ({ shells: model.shells }),
});

export const ShellCacheLoaderMessage = UiSchema.TaggedEnum({
  Loaded: { shells: Schema.Array(CachedShell) },
  AskedForget: { brainIds: Schema.Array(BrainId) },
  Forgot: { brainIds: Schema.Array(BrainId) },
});

export type ShellCacheLoaderMessage = typeof ShellCacheLoaderMessage.Type;

export const ShellCacheLoaderEvents = UiSchema.TaggedEnum({
  Forgot: { brainIds: Schema.Array(BrainId) },
});

export const ShellCacheLoaderProps = Schema.Struct({
  forget: Schema.Array(BrainId),
});

export type ShellCacheLoaderProps = typeof ShellCacheLoaderProps.Type;

const ShellCacheLoaderDef = Html.component({
  name: "ShellCacheLoader",
  props: ShellCacheLoaderProps,
  model: Schema.Struct({}),
  message: ShellCacheLoaderMessage,
  events: ShellCacheLoaderEvents,
  reads: { cachedShells: { owner: CachedShells, optional: true } },
});

export const ShellCacheLoaderNoDeps = ShellCacheLoaderDef.make({
  init: ($) =>
    $.set({}).run(
      LoadCachedShells.make().pipe(
        Command.map((shells) => ShellCacheLoaderMessage.Loaded({ shells }))
      )
    ),
  update: {
    Loaded: ($, { shells }) =>
      $.send(
        CachedShells,
        CachedShellsMessage.LoadedShells({
          shells: shells.filter(
            (shell) => !$.props.forget.includes(shell.brainId)
          ),
        })
      ),
    AskedForget: ($, { brainIds }) =>
      $.send(CachedShells, CachedShellsMessage.ForgotShells({ brainIds })).run(
        ForgetShells.make({ brainIds }).pipe(
          Command.map(() => ShellCacheLoaderMessage.Forgot({ brainIds }))
        )
      ),
    Forgot: ($, { brainIds }) =>
      $.emit(ShellCacheLoaderEvents.Forgot({ brainIds })),
  },
  subscriptions: ({ props }) =>
    props.forget.length === 0
      ? []
      : [
          Subscription.make(
            "shell-cache/forget",
            [...props.forget],
            (brainIds) =>
              Stream.make(
                ShellCacheLoaderMessage.AskedForget({
                  brainIds: brainIds.map((brainId) => BrainId.make(brainId)),
                })
              )
          ),
        ],
  view: (h) => h.span.attrs({ "data-slot": "shell-cache", hidden: "" }),
});

export const ShellCacheLoader = Component.provide(ShellCacheLoaderNoDeps, [
  shellCacheCommands,
]);

export const ShellCacheKeeperMessage = UiSchema.TaggedEnum({
  SawSidebar: {},
  Kept: { shell: CachedShell },
});

export type ShellCacheKeeperMessage = typeof ShellCacheKeeperMessage.Type;

export const ShellCacheKeeperProps = Schema.Struct({ brainId: BrainId });

export const ShellCacheKeeperModel = Schema.Struct({
  keeping: Schema.Boolean,
  behind: Schema.Boolean,
});

const ShellCacheKeeperDef = Html.component({
  name: "ShellCacheKeeper",
  props: ShellCacheKeeperProps,
  model: ShellCacheKeeperModel,
  message: ShellCacheKeeperMessage,
  reads: { cachedShells: { owner: CachedShells, optional: true } },
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
      onChange: () => ShellCacheKeeperMessage.SawSidebar(),
    },
  },
});

const liveSidebarOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >
): Option.Option<ShellSidebar> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const keepCommand = (brainId: BrainId, sidebar: ShellSidebar) =>
  KeepShell.make({ brainId, sidebar }).pipe(
    Command.map((shell) => ShellCacheKeeperMessage.Kept({ shell }))
  );

const handleSawSidebar = ShellCacheKeeperDef.update("SawSidebar", ($) =>
  Option.match(liveSidebarOf($.queries.sidebar), {
    onNone: () => $.model,
    onSome: (sidebar) =>
      $.model.keeping
        ? $.evolve({ behind: true })
        : $.evolve({ keeping: true, behind: false }).run(
            keepCommand($.props.brainId, sidebar)
          ),
  })
);

const handleKept = ShellCacheKeeperDef.update("Kept", ($, { shell }) => {
  const kept = $.send(CachedShells, CachedShellsMessage.KeptShell({ shell }));

  return Option.match(
    Option.filter(liveSidebarOf($.queries.sidebar), () => $.model.behind),
    {
      onNone: () => kept.evolve({ keeping: false, behind: false }),
      onSome: (sidebar) =>
        kept
          .evolve({ behind: false })
          .run(keepCommand($.props.brainId, sidebar)),
    }
  );
});

export const ShellCacheKeeperNoDeps = ShellCacheKeeperDef.make({
  init: () => ({ keeping: false, behind: false }),
  update: {
    SawSidebar: handleSawSidebar,
    Kept: handleKept,
  },
  view: (h) => h.span.attrs({ "data-slot": "shell-cache-keeper", hidden: "" }),
});

export const ShellCacheKeeper = Component.provide(ShellCacheKeeperNoDeps, [
  shellCacheCommands,
]);
