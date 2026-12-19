import { BrainId, ProjectId } from "@cairn/domain/Ids";
import { Effect, Option, Schema, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  ClientSettings,
  DEFAULT_SETTINGS,
  Settings,
} from "./domain/ClientSettings.ts";
import { Navigation } from "./domain/Navigation.ts";
import {
  brainOfRoute,
  formatRoute,
  parseRoute,
  Route,
} from "./domain/Route.ts";
import type { CachedShell } from "./domain/ShellCache.ts";
import { AddBrainDialogNoDeps } from "./features/brains/AddBrainDialog.ts";
import {
  BrainLine,
  BrainSwitcherNoDeps,
} from "./features/brains/BrainSwitcher.ts";
import { connectionProblemText, connectionWord } from "./features/Describe.ts";
import { OnboardingWizardNoDeps } from "./features/onboarding/OnboardingWizard.ts";
import {
  cachedSidebarOf,
  ShellCacheLoader,
  ShellCacheOwner,
} from "./features/shell/CachedShells.ts";
import { CachedShellView } from "./features/shell/CachedShellView.ts";
import { AttentionCleared } from "./features/shell/PageSignals.ts";
import { ShellFrame, ShellOverlay } from "./features/shell/ShellFrame.ts";
import { boundKeys } from "./features/shell/ThreadKeys.ts";
import { OpenedLinkOwner } from "./features/thread/LinkedRequest.ts";
import type { OpenedLink } from "./features/thread/LinkedRequest.ts";
import { ThreadPanel } from "./features/thread/ThreadView.ts";
import { Banner } from "./kit/Banner.ts";
import { Button, buttonDefaults } from "./kit/Button.ts";
import { TYPE, WEIGHT_STRONG } from "./kit/Classes.ts";
import { DelayedStatus } from "./kit/DelayedStatus.ts";
import {
  ConnectBrains,
  ForgetBrain,
  ReconnectBrain,
  SelectBrain,
} from "./queries/BrainCommands.ts";
import {
  ClientStart,
  LoadClient,
  NavigateTo,
  RedirectTo,
} from "./queries/ClientCommands.ts";
import {
  ConnectionProblem,
  ConnectionState,
  ConnectionSupervisor,
} from "./queries/ConnectionSupervisor.ts";
import type { Connections } from "./queries/ConnectionSupervisor.ts";

export const BrainStatus = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  url: Schema.String,
  state: ConnectionState,
  problem: Schema.Option(ConnectionProblem),
  mount: Schema.Int,
});

export type BrainStatus = typeof BrainStatus.Type;

export const AppMessage = UiSchema.TaggedEnum({
  LoadedClient: { start: ClientStart },
  ChangedLocation: { path: Schema.String },
  OpenedLink: { path: Schema.String },
  ChangedConnections: { brains: Schema.Array(BrainStatus) },
  ConnectedBrains: {},
  Navigated: { path: Schema.String },
  SelectedBrain: { brainId: BrainId },
  AskedAddBrain: {},
  AddedBrain: { brainId: BrainId },
  AskedReconnect: { brainId: BrainId },
  AskedRemove: { brainId: BrainId },
  ChangedOverlay: { overlay: ShellOverlay },
  ChangedPanel: { panel: ThreadPanel },
  ChangedClientSettings: { settings: Settings },
  PressedScratch: { modal: Schema.Boolean },
  PressedPalette: { modal: Schema.Boolean },
  FinishedOnboarding: {
    brainId: BrainId,
    projectId: Schema.Option(ProjectId),
  },
  ForgotShells: { brainIds: Schema.Array(BrainId) },
});

export type AppMessage = typeof AppMessage.Type;

export const AppModel = Schema.Struct({
  loaded: Schema.Boolean,
  route: Route,
  brains: Schema.Array(BrainLine),
  connectionsKnown: Schema.Boolean,
  activeBrainId: Schema.Option(BrainId),
  pageAddress: Schema.Option(Schema.String),
  overlay: ShellOverlay,
  panel: ThreadPanel,
  settings: Settings,
  forgetting: Schema.Array(BrainId),
  linksOpened: Schema.Int,
});

export type AppModel = typeof AppModel.Type;

const AppDef = Html.component({
  name: "App",
  model: AppModel,
  message: AppMessage,
});

export const statusesOf = (
  connections: Connections
): ReadonlyArray<BrainStatus> =>
  [...connections.values()].map((connection) => ({
    brainId: connection.entry.brainId,
    name: Option.match(connection.descriptor, {
      onNone: () => connection.entry.name,
      onSome: (descriptor) => descriptor.name,
    }),
    url: connection.entry.url,
    state: connection.state,
    problem: connection.problem,
    mount: connection.mount,
  }));

export const linesOf = (
  statuses: ReadonlyArray<BrainStatus>
): ReadonlyArray<BrainLine> =>
  statuses.map((status) => ({
    brainId: status.brainId,
    name: status.name,
    url: status.url,
    state: status.state,
    problem: status.problem,
    generation: status.mount,
  }));

export const overlayAfterScratchKey = (
  overlay: ShellOverlay,
  modal: boolean
): ShellOverlay => {
  if (overlay === "scratch") {
    return "none";
  }

  return modal ? overlay : "scratch";
};

export const overlayAfterPaletteKey = (
  overlay: ShellOverlay,
  modal: boolean
): ShellOverlay => {
  if (overlay === "palette") {
    return "none";
  }

  return modal ? overlay : "palette";
};

export const openedLinkOf = ({
  brains,
  linksOpened,
  route,
}: AppModel): OpenedLink => ({
  opened: linksOpened,
  live: Option.exists(
    brainOfRoute(route),
    (brainId) =>
      brains.find((line) => line.brainId === brainId)?.state === "live"
  ),
  request:
    route._tag === "Thread"
      ? Option.map(route.approvalId, (approvalId) => ({
          brainId: route.brainId,
          threadId: route.threadId,
          approvalId,
        }))
      : Option.none(),
});

const homeOf = (brainId: BrainId): string =>
  formatRoute(Route.BrainHome({ brainId }));

const ONBOARDING = formatRoute(Route.Onboarding());

const redirectOf = (model: AppModel): Option.Option<string> => {
  if (model.route._tag !== "Home") {
    return Option.none();
  }

  return Option.some(
    Option.match(model.activeBrainId, {
      onNone: () =>
        Option.match(Option.fromNullishOr(model.brains[0]), {
          onNone: () => ONBOARDING,
          onSome: (brain) => homeOf(brain.brainId),
        }),
      onSome: homeOf,
    })
  );
};

const handleLoaded = AppDef.update("LoadedClient", ($, { start }) => {
  const route =
    $.model.linksOpened > 0 ? $.model.route : parseRoute(start.path);
  const next = {
    ...$.model,
    loaded: true,
    route,
    activeBrainId: Option.orElse(
      brainOfRoute(route),
      () => start.activeBrainId
    ),
    pageAddress: start.pageAddress,
    settings: start.settings,
  };
  const redirect =
    route._tag === "Home"
      ? Option.some(
          Option.match(next.activeBrainId, {
            onNone: () => ONBOARDING,
            onSome: homeOf,
          })
        )
      : Option.none();

  return Option.match(redirect, {
    onNone: () => $.set(next),
    onSome: (path) =>
      $.set({ ...next, route: parseRoute(path) }).run(
        RedirectTo.make({ path })
      ),
  });
});

const linksOpenedAt = (model: AppModel, route: Route): number =>
  route._tag === "Thread" &&
  Option.isSome(route.approvalId) &&
  formatRoute(route) !== formatRoute(model.route)
    ? model.linksOpened + 1
    : model.linksOpened;

const handleLocation = AppDef.update("ChangedLocation", ($, { path }) => {
  const route = parseRoute(path);
  const brainId = brainOfRoute(route);
  const switched =
    Option.isSome(brainId) &&
    !Option.exists($.model.activeBrainId, (active) => active === brainId.value);
  const next = $.evolve({
    route,
    activeBrainId: Option.orElse(brainId, () => $.model.activeBrainId),
    panel: switched ? "none" : $.model.panel,
    linksOpened: linksOpenedAt($.model, route),
  });

  if (Option.isSome(brainId) && switched) {
    return next.run(SelectBrain.make({ brainId: brainId.value }));
  }

  return Option.match(redirectOf({ ...$.model, route }), {
    onNone: () => next,
    onSome: (target) => next.run(RedirectTo.make({ path: target })),
  });
});

const handleOpenedLink = AppDef.update("OpenedLink", ($, { path }) => {
  const route = parseRoute(path);

  if (!$.model.loaded) {
    return $.evolve({ route, linksOpened: $.model.linksOpened + 1 });
  }

  const brainId = brainOfRoute(route);
  const switched =
    Option.isSome(brainId) &&
    !Option.exists($.model.activeBrainId, (active) => active === brainId.value);
  const next = $.evolve({
    route,
    activeBrainId: Option.orElse(brainId, () => $.model.activeBrainId),
    overlay: "none",
    panel: switched ? "none" : $.model.panel,
    linksOpened: $.model.linksOpened + 1,
  });

  if (Option.isSome(brainId) && switched) {
    return next.run(SelectBrain.make({ brainId: brainId.value }));
  }

  return Option.match(redirectOf({ ...$.model, route }), {
    onNone: () => next,
    onSome: (target) => next.run(RedirectTo.make({ path: target })),
  });
});

const handleAddedBrain = AppDef.update("AddedBrain", ($, { brainId }) => {
  const next = $.evolve({
    overlay: "none",
    activeBrainId: Option.some(brainId),
    panel: "none",
  });

  return $.model.route._tag === "Thread" && $.model.route.brainId === brainId
    ? next
    : next
        .evolve({ route: Route.BrainHome({ brainId }) })
        .run(NavigateTo.make({ path: homeOf(brainId) }));
});

const handleNavigated = AppDef.update("Navigated", ($, { path }) => {
  const route = parseRoute(path);
  const brainId = brainOfRoute(route);
  const switched =
    Option.isSome(brainId) &&
    !Option.exists($.model.activeBrainId, (active) => active === brainId.value);
  const next = $.evolve({
    route,
    activeBrainId: Option.orElse(brainId, () => $.model.activeBrainId),
    overlay: $.model.overlay === "scratch" ? "scratch" : "none",
    panel: switched ? "none" : $.model.panel,
    linksOpened: linksOpenedAt($.model, route),
  }).run(NavigateTo.make({ path }));

  return Option.isSome(brainId) && switched
    ? next.run(SelectBrain.make({ brainId: brainId.value }))
    : next;
});

const handleRemove = AppDef.update("AskedRemove", ($, { brainId }) => {
  const others = $.model.brains.filter((line) => line.brainId !== brainId);
  const wasActive = Option.exists(
    $.model.activeBrainId,
    (active) => active === brainId
  );

  const forgetting = [...$.model.forgetting, brainId];

  if (!wasActive) {
    return $.evolve({ brains: others, forgetting }).run(
      ForgetBrain.make({ brainId })
    );
  }

  const path = Option.match(Option.fromNullishOr(others[0]), {
    onNone: () => ONBOARDING,
    onSome: (brain) => homeOf(brain.brainId),
  });

  return $.evolve({
    brains: others,
    forgetting,
    activeBrainId: Option.map(
      Option.fromNullishOr(others[0]),
      (brain) => brain.brainId
    ),
    route: parseRoute(path),
  })
    .run(ForgetBrain.make({ brainId }))
    .run(NavigateTo.make({ path }));
});

const navigationChanges = Subscription.make(
  "navigation",
  Stream.unwrap(
    Effect.gen(function* () {
      const navigation = yield* Navigation;

      return Stream.merge(
        navigation.changes.pipe(
          Stream.map((path) => AppMessage.ChangedLocation({ path }))
        ),
        navigation.opened.pipe(
          Stream.map((path) => AppMessage.OpenedLink({ path }))
        )
      );
    })
  )
);

const connectionChanges = Subscription.make(
  "connections",
  Stream.unwrap(
    Effect.gen(function* () {
      const supervisor = yield* ConnectionSupervisor;

      return supervisor.changes.pipe(
        Stream.map((connections) =>
          AppMessage.ChangedConnections({ brains: statusesOf(connections) })
        )
      );
    })
  )
);

export const clientSettingsChanges = Subscription.make(
  "client-settings",
  Stream.unwrap(
    Effect.gen(function* () {
      const settings = yield* ClientSettings;

      return settings.changes.pipe(
        Stream.map((next) =>
          AppMessage.ChangedClientSettings({ settings: next })
        )
      );
    })
  )
);

const notPaired = (h: Html.H<AppMessage>) => [
  h.h1
    .class("text-ink-1", TYPE.title, WEIGHT_STRONG)
    .children("This brain is not paired here"),
  Button(
    h,
    {
      ...buttonDefaults<AppMessage>(),
      variant: "primary",
      onPress: Option.some(AppMessage.AskedAddBrain()),
    },
    ["Add a brain"]
  ),
];

export const shellsToForget = (model: AppModel): ReadonlyArray<BrainId> => [
  ...new Set([
    ...model.forgetting,
    ...model.brains
      .filter((line) => line.state === "unauthenticated")
      .map((line) => line.brainId),
  ]),
];

const offlineBody = (
  h: Html.H<AppMessage>,
  model: AppModel,
  brain: Option.Option<BrainLine>
) =>
  Option.match(brain, {
    onNone: () =>
      model.connectionsKnown
        ? notPaired(h)
        : [
            h.p
              .attrs({
                "data-slot": "brain-connecting",
                role: "status",
              })
              .class("text-ink-3", TYPE.ui)
              .children("Connecting to this brain"),
          ],
    onSome: (line) => [
      h.h1.class("text-ink-1", TYPE.title, WEIGHT_STRONG).children(line.name),
      Banner(h, {
        tone: line.state === "offline" ? "failed" : "waiting",
        mark: Option.some(
          line.state === "connecting" || line.state === "reconnecting"
            ? "busy"
            : "warning"
        ),
        title: connectionWord(line.state),
        detail: Option.map(line.problem, connectionProblemText),
        actions: [
          Button(
            h,
            {
              ...buttonDefaults<AppMessage>(),
              size: "small",
              onPress: Option.some(
                AppMessage.AskedReconnect({ brainId: line.brainId })
              ),
            },
            ["Reconnect"]
          ),
        ],
      }),
    ],
  });

const offlineSwitcher = (h: Html.H<AppMessage>, model: AppModel) =>
  BrainSwitcherNoDeps(h, {
    props: { brains: model.brains, activeBrainId: model.activeBrainId },
    onEmit: {
      Selected: ({ brainId }) =>
        AppMessage.Navigated({ path: homeOf(brainId) }),
      AddBrain: () => AppMessage.AskedAddBrain(),
      Reconnect: ({ brainId }) => AppMessage.AskedReconnect({ brainId }),
      Remove: ({ brainId }) => AppMessage.AskedRemove({ brainId }),
    },
  });

const offlineScreen = (
  h: Html.H<AppMessage>,
  model: AppModel,
  shells: ReadonlyArray<CachedShell>,
  brainId: BrainId,
  brain: Option.Option<BrainLine>
) => {
  const drawsCache = Option.match(brain, {
    onNone: () => !model.connectionsKnown,
    onSome: (line) => line.state !== "unauthenticated",
  });
  const cached = drawsCache ? cachedSidebarOf(shells, brainId) : Option.none();

  if (Option.isSome(cached)) {
    return CachedShellView(h, {
      brainId,
      brainName: Option.match(brain, {
        onNone: () => "Brain",
        onSome: (line) => line.name,
      }),
      state: Option.map(brain, (line) => line.state),
      route: model.route,
      sidebar: cached.value,
      sidebarHidden: model.settings.sidebarHidden,
      switcher: offlineSwitcher(h, model),
      body: offlineBody(h, model, brain),
      navigate: (path) => AppMessage.Navigated({ path }),
    });
  }

  return h.div
    .attrs({ "data-slot": "brain-offline" })
    .class("flex h-dvh w-full bg-surface-frame text-ink-1")
    .children(
      h.nav
        .class(
          "flex w-[52px] shrink-0 flex-col items-center bg-surface-rail py-(--space-3)"
        )
        .children(offlineSwitcher(h, model)),
      h.main
        .class(
          "flex flex-1 flex-col items-center justify-center bg-surface-ground p-(--space-6) md:my-2 md:mr-2 md:rounded-xl md:shadow-(--elevation-1)"
        )
        .children(
          h.div
            .class("flex w-full max-w-md flex-col gap-(--space-3)")
            .children(offlineBody(h, model, brain))
        )
    );
};

const appView = (
  h: Html.H<AppMessage>,
  model: AppModel,
  shells: ReadonlyArray<CachedShell>
) => {
  const shellCache = h.div
    .key("app-shell-cache")
    .class("contents")
    .children(
      ShellCacheLoader(h, {
        key: "shell-cache-loader",
        props: { forget: shellsToForget(model) },
        onEmit: {
          Forgot: ({ brainIds }) => AppMessage.ForgotShells({ brainIds }),
        },
      })
    );

  if (!model.loaded) {
    return h.div
      .attr("data-slot", "app")
      .class("contents")
      .children(
        h.div
          .key("app-page")
          .attrs({ "data-slot": "app-loading", role: "status" })
          .class(
            "flex h-dvh items-center justify-center bg-surface-ground text-ink-3"
          )
          .children(
            DelayedStatus(h, {
              key: "app-opening",
              props: { status: Option.some("opening") },
              view: ({ shown }) =>
                h.span.children(Option.isSome(shown) ? "Opening Cairn" : ""),
            })
          ),
        shellCache
      );
  }

  const brainId = brainOfRoute(model.route);
  const onboarding =
    model.route._tag === "Onboarding" ||
    (model.route._tag === "Home" && model.brains.length === 0);
  const attentionCleared = AttentionCleared(h, { key: "attention-cleared" });

  const page = onboarding
    ? [
        OnboardingWizardNoDeps(h, {
          props: { brains: model.brains, pageAddress: model.pageAddress },
          onEmit: {
            Finished: ({ brainId: finished, projectId }) =>
              AppMessage.FinishedOnboarding({ brainId: finished, projectId }),
          },
        }),
        attentionCleared,
      ]
    : Option.match(brainId, {
        onNone: () => [
          h.main
            .class(
              "m-auto flex flex-col items-center gap-(--space-2) p-(--space-6)"
            )
            .children(
              h.h1.class("text-ink-1", TYPE.title).children("Nothing here"),
              Button(
                h,
                {
                  ...buttonDefaults<AppMessage>(),
                  onPress: Option.some(AppMessage.Navigated({ path: "/" })),
                },
                ["Go home"]
              )
            ),
          attentionCleared,
        ],
        onSome: (active) => {
          const brain = Option.fromNullishOr(
            model.brains.find((line) => line.brainId === active)
          );

          if (Option.isNone(brain) || brain.value.generation === 0) {
            return [
              offlineScreen(h, model, shells, active, brain),
              attentionCleared,
            ];
          }

          return ShellFrame(h, {
            key: `${active}:${String(brain.value.generation)}`,
            props: {
              brainId: active,
              brains: model.brains,
              route: model.route,
              panel: model.panel,
              overlay: model.overlay,
              clientSettings: model.settings,
              brainUrl: brain.value.url,
            },
            onEmit: {
              Navigate: ({ path }) => AppMessage.Navigated({ path }),
              ChangedOverlay: ({ overlay }) =>
                AppMessage.ChangedOverlay({ overlay }),
              ChangedPanel: ({ panel }) => AppMessage.ChangedPanel({ panel }),
              SelectedBrain: ({ brainId: selected }) =>
                AppMessage.SelectedBrain({ brainId: selected }),
              AddBrain: () => AppMessage.AskedAddBrain(),
              ReconnectBrain: ({ brainId: target }) =>
                AppMessage.AskedReconnect({ brainId: target }),
              RemoveBrain: ({ brainId: target }) =>
                AppMessage.AskedRemove({ brainId: target }),
              ChangedClientSettings: ({ settings }) =>
                AppMessage.ChangedClientSettings({ settings }),
            },
          });
        },
      });

  return h.div
    .attr("data-slot", "app")
    .class("contents")
    .children(
      h.div.key("app-page").class("contents").children(page),
      h.div
        .key("app-add-brain")
        .class("contents")
        .children(
          AddBrainDialogNoDeps(h, {
            props: { open: model.overlay === "add-brain" },
            onEmit: {
              Closed: () => AppMessage.ChangedOverlay({ overlay: "none" }),
              Added: ({ brainId: added }) =>
                AppMessage.AddedBrain({ brainId: added }),
            },
          })
        ),
      shellCache
    );
};

export const App = AppDef.make({
  init: ($) =>
    $.set({
      loaded: false,
      route: Route.Home(),
      brains: [],
      connectionsKnown: false,
      activeBrainId: Option.none(),
      pageAddress: Option.none(),
      overlay: "none",
      panel: "none",
      settings: DEFAULT_SETTINGS,
      forgetting: [],
      linksOpened: 0,
    })
      .run(
        LoadClient.make().pipe(
          Command.map((start) => AppMessage.LoadedClient({ start }))
        )
      )
      .run(
        ConnectBrains.make().pipe(
          Command.map(() => AppMessage.ConnectedBrains())
        )
      ),
  update: {
    LoadedClient: handleLoaded,
    ChangedLocation: handleLocation,
    OpenedLink: handleOpenedLink,
    ChangedConnections: ($, { brains }) =>
      $.evolve({
        brains: linesOf(brains),
        connectionsKnown: $.model.connectionsKnown || brains.length > 0,
      }),
    ConnectedBrains: ($) => $.evolve({ connectionsKnown: true }),
    Navigated: handleNavigated,
    SelectedBrain: ($, { brainId }) =>
      $.evolve({
        activeBrainId: Option.some(brainId),
        route: Route.BrainHome({ brainId }),
        panel: "none",
      })
        .run(SelectBrain.make({ brainId }))
        .run(NavigateTo.make({ path: homeOf(brainId) })),
    AskedAddBrain: ($) => $.evolve({ overlay: "add-brain" }),
    AddedBrain: handleAddedBrain,
    AskedReconnect: ($, { brainId }) => $.run(ReconnectBrain.make({ brainId })),
    AskedRemove: handleRemove,
    ChangedOverlay: ($, { overlay }) => $.evolve({ overlay }),
    ChangedPanel: ($, { panel }) => $.evolve({ panel }),
    ChangedClientSettings: ($, { settings }) => $.evolve({ settings }),
    PressedScratch: ($, { modal }) =>
      $.evolve({ overlay: overlayAfterScratchKey($.model.overlay, modal) }),
    PressedPalette: ($, { modal }) =>
      $.evolve({ overlay: overlayAfterPaletteKey($.model.overlay, modal) }),
    FinishedOnboarding: ($, { brainId }) =>
      $.evolve({
        activeBrainId: Option.some(brainId),
        route: Route.BrainHome({ brainId }),
      }).run(NavigateTo.make({ path: homeOf(brainId) })),
    ForgotShells: ($, { brainIds }) =>
      $.evolve({
        forgetting: $.model.forgetting.filter(
          (brainId) => !brainIds.includes(brainId)
        ),
      }),
  },
  subscriptions: ($) => [
    navigationChanges,
    connectionChanges,
    clientSettingsChanges,
    boundKeys<"app", AppMessage>($.model.settings.keyBindings, "app", {
      scratch: (_index, modal) => AppMessage.PressedScratch({ modal }),
      "command-palette": (_index, modal) =>
        AppMessage.PressedPalette({ modal }),
    }),
  ],
  view: (h, model) =>
    ShellCacheOwner(h, {
      key: "shell-cache",
      view: (cache) =>
        OpenedLinkOwner(h, {
          key: "opened-link",
          props: openedLinkOf(model),
          view: () => appView(h, model, cache.shells),
        }),
    }),
});
