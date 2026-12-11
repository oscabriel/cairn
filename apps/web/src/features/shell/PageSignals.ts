import {
  ApprovalId,
  BRAIN_KEY,
  BrainId,
  ProjectId,
  ThreadId,
} from "@cairn/domain/Ids";
import type {
  ShellSidebar,
  SidebarThread,
} from "@cairn/domain/views/ShellSidebarView";
import { isLiveActivity } from "@cairn/domain/views/ShellSidebarView";
import {
  Clock,
  Effect,
  Layer,
  Match,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import {
  BrowserSignals,
  ChimeKind,
  TabPresence,
} from "../../domain/BrowserSignals.ts";
import { Sounds } from "../../domain/ClientSettings.ts";
import { formatRoute, Route } from "../../domain/Route.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { titleOr } from "../Describe.ts";

export const APP_TITLE = "Cairn";

export const BASE_ICON_HREF = "/icons/favicon.svg";

export const CHIME_COALESCE_MILLIS = 1500;

const TITLE_SEPARATOR = " · ";

const BADGE_FILL = "#b2690a";

const MAX_BADGE_DIGITS = 9;

const findThread = (
  sidebar: ShellSidebar,
  threadId: ThreadId
): Option.Option<SidebarThread> =>
  Option.fromUndefinedOr(
    sidebar.threads.find((thread) => thread.threadId === threadId)
  );

const projectTitleOf = (
  sidebar: ShellSidebar,
  projectId: ProjectId
): Option.Option<string> =>
  Option.map(
    Option.fromUndefinedOr(
      sidebar.projects.find((project) => project.projectId === projectId)
    ),
    (project): string => project.title
  );

const threadPlaceOf = (
  sidebar: ShellSidebar,
  threadId: ThreadId
): ReadonlyArray<string> => {
  const project = sidebar.projects.find(
    (shown) =>
      Option.contains(shown.projectThreadId, threadId) ||
      shown.earlierThreadIds.includes(threadId)
  );

  if (project !== undefined) {
    return [project.title];
  }

  return Option.match(findThread(sidebar, threadId), {
    onNone: () => [],
    onSome: (thread) => [
      titleOr(thread.title, "Untitled thread"),
      ...Option.toArray(projectTitleOf(sidebar, thread.projectId)),
    ],
  });
};

const placeOf = (
  sidebar: ShellSidebar,
  route: Route,
  activeProject: Option.Option<ProjectId>
): ReadonlyArray<string> =>
  Match.valueTags(route, {
    Thread: ({ threadId }) => threadPlaceOf(sidebar, threadId),
    BrainHome: () =>
      Option.toArray(
        Option.flatMap(activeProject, (projectId) =>
          projectTitleOf(sidebar, projectId)
        )
      ),
    Settings: () => ["Settings"],
    Usage: () => ["Usage"],
    Scheduled: () => ["Scheduled"],
    Workflows: () => ["Workflows"],
    Home: (): ReadonlyArray<string> => [],
    Onboarding: (): ReadonlyArray<string> => [],
    NotFound: (): ReadonlyArray<string> => [],
  });

const withoutRepeats = (parts: ReadonlyArray<string>): ReadonlyArray<string> =>
  parts.filter((part, index) => index === 0 || parts[index - 1] !== part);

export const titleOf = (
  sidebar: Option.Option<ShellSidebar>,
  route: Route,
  activeProject: Option.Option<ProjectId>
): string => {
  const place = Option.match(sidebar, {
    onNone: () =>
      route._tag === "Settings" ||
      route._tag === "Usage" ||
      route._tag === "Scheduled" ||
      route._tag === "Workflows"
        ? [route._tag]
        : [],
    onSome: (shown) => placeOf(shown, route, activeProject),
  });
  const count = Option.match(sidebar, {
    onNone: () => 0,
    onSome: (shown) => shown.needsYouCount,
  });
  const title = withoutRepeats([...place, APP_TITLE]).join(TITLE_SEPARATOR);

  return count > 0 ? `(${String(count)}) ${title}` : title;
};

const badgeLabelOf = (count: number): string =>
  count > MAX_BADGE_DIGITS ? `${String(MAX_BADGE_DIGITS)}+` : String(count);

export const badgeSvg = (count: number): string => {
  const label = badgeLabelOf(count);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14">`,
    `<style>rect{fill:#111111}@media (prefers-color-scheme: dark){rect{fill:#fafafa}}</style>`,
    `<rect x="4" y="0.5" width="6" height="3.5" rx="0.5"/>`,
    `<rect x="2" y="5.25" width="10" height="3.5" rx="0.5"/>`,
    `<rect x="0" y="10" width="14" height="3.5" rx="0.5"/>`,
    `<circle cx="9.5" cy="4.5" r="4.5" fill="${BADGE_FILL}"/>`,
    `<text x="9.5" y="6.6" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="700" font-size="${label.length > 1 ? "5" : "6.2"}" fill="#ffffff">${label}</text>`,
    `</svg>`,
  ].join("");
};

export const faviconHrefOf = (count: number): string =>
  count > 0
    ? `data:image/svg+xml,${encodeURIComponent(badgeSvg(count))}`
    : BASE_ICON_HREF;

export const Attention = Schema.Struct({
  live: Schema.Array(ThreadId),
  requests: Schema.Array(ApprovalId),
});

export type Attention = typeof Attention.Type;

const isTalkedTo = (thread: SidebarThread): boolean =>
  Option.isNone(thread.lineage);

export const attentionOf = (sidebar: ShellSidebar): Attention => ({
  live: sidebar.threads
    .filter(
      (thread) => isTalkedTo(thread) && isLiveActivity(thread.run.activity)
    )
    .map((thread) => thread.threadId),
  requests: sidebar.requests.map((request) => request.approvalId),
});

export const Chime = Schema.Struct({
  kind: ChimeKind,
  threadIds: Schema.Array(ThreadId),
});

export type Chime = typeof Chime.Type;

export const chimesOf = (
  before: Attention,
  after: ShellSidebar
): ReadonlyArray<Chime> => {
  const asked = after.requests.filter(
    (request) => !before.requests.includes(request.approvalId)
  );
  const askedRoots = new Set(asked.map((request) => request.rootThreadId));
  const finished = before.live.filter((threadId) =>
    Option.exists(
      findThread(after, threadId),
      (thread) =>
        !isLiveActivity(thread.run.activity) && !askedRoots.has(threadId)
    )
  );

  return [
    ...asked.map((request): Chime => ({
      kind: "asked",
      threadIds: [request.threadId, request.rootThreadId],
    })),
    ...finished.map((threadId): Chime => ({
      kind: "finished",
      threadIds: [threadId],
    })),
  ];
};

const watches = (tab: TabPresence, chime: Chime): boolean =>
  tab.visible &&
  Option.exists(tab.threadId, (threadId) => chime.threadIds.includes(threadId));

export const chimeKindHeardHere = (
  here: TabPresence,
  others: ReadonlyArray<TabPresence>,
  chimes: ReadonlyArray<Chime>
): Option.Option<ChimeKind> => {
  const sameBrain = others.filter((tab) => tab.brainId === here.brainId);
  const heardElsewhere =
    !here.visible && sameBrain.some((tab) => tab.visible && tab.chimes);
  const unwatched = chimes.filter(
    (chime) =>
      !watches(here, chime) && !sameBrain.some((tab) => watches(tab, chime))
  );

  if (heardElsewhere || unwatched.length === 0) {
    return Option.none();
  }

  return Option.some(
    unwatched.some((chime) => chime.kind === "asked") ? "asked" : "finished"
  );
};

export const makeShowAttention = Effect.gen(function* () {
  const browser = yield* BrowserSignals;

  return Effect.fn("ShowAttention.show")(function* ({
    count,
  }: {
    readonly count: number;
  }) {
    yield* browser.showIcon(faviconHrefOf(count));
    yield* browser.showBadge(count);
  });
});

export class ShowAttention extends Command.Service<ShowAttention>()(
  "cairn/web/ShowAttention",
  { args: { count: Schema.Int }, mode: "switch" }
) {
  static readonly layer = this.toLayer(makeShowAttention);
}

export class CloseThreadNotifications extends Command.Service<CloseThreadNotifications>()(
  "cairn/web/CloseThreadNotifications",
  { args: { tag: ThreadId }, mode: "queue" }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const browser = yield* BrowserSignals;

      return ({ tag }) => browser.closeNotifications(tag);
    })
  );
}

export class SharePresence extends Command.Service<SharePresence>()(
  "cairn/web/SharePresence",
  { args: { presence: TabPresence }, mode: "queue" }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const browser = yield* BrowserSignals;

      return ({ presence }) => browser.sharePresence(presence);
    })
  );
}

export class ArmChime extends Command.Service<ArmChime>()(
  "cairn/web/ArmChime",
  { args: { on: Schema.Boolean }, mode: "queue" }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const browser = yield* BrowserSignals;

      return ({ on }) => browser.armChime(on);
    })
  );
}

export const ChimeRequest = Schema.Struct({
  chimes: Schema.Array(Chime),
  here: TabPresence,
});

export type ChimeRequest = typeof ChimeRequest.Type;

export const makePlayChime = Effect.gen(function* () {
  const browser = yield* BrowserSignals;
  const lastChimeAt = yield* Ref.make(Option.none<number>());

  return Effect.fn("PlayChime.play")(function* ({
    chimes,
    here,
  }: ChimeRequest) {
    const others = yield* browser.otherTabs;
    const heard = chimeKindHeardHere(here, others, chimes);

    if (Option.isNone(heard)) {
      return;
    }

    const now = yield* Clock.currentTimeMillis;
    const plays = yield* Ref.modify(lastChimeAt, (last) =>
      Option.exists(last, (at) => now - at < CHIME_COALESCE_MILLIS)
        ? [false, last]
        : [true, Option.some(now)]
    );

    if (plays) {
      yield* browser.playChime(heard.value);
    }
  });
});

export class PlayChime extends Command.Service<PlayChime>()(
  "cairn/web/PlayChime",
  { args: ChimeRequest, mode: "queue" }
) {
  static readonly layer = this.toLayer(makePlayChime);
}

export const pageSignalCommands = Layer.mergeAll(
  ShowAttention.layer,
  CloseThreadNotifications.layer,
  SharePresence.layer,
  ArmChime.layer,
  PlayChime.layer
);

export const PageSignalsProps = Schema.Struct({
  brainId: BrainId,
  route: Route,
  activeProject: Schema.Option(ProjectId),
  openThread: Schema.Option(ThreadId),
  sounds: Sounds,
});

export type PageSignalsProps = typeof PageSignalsProps.Type;

export const PageSignalsModel = Schema.Struct({
  visible: Schema.Boolean,
  shownCount: Schema.Option(Schema.Int),
  closedFor: Schema.Option(ThreadId),
  presence: Schema.Option(TabPresence),
  armed: Schema.Boolean,
  attention: Schema.Option(Attention),
});

export type PageSignalsModel = typeof PageSignalsModel.Type;

export const PageSignalsMessage = UiSchema.TaggedEnum({
  SawSidebar: {},
  ChangedPage: {},
  ChangedVisibility: { visible: Schema.Boolean },
});

export type PageSignalsMessage = typeof PageSignalsMessage.Type;

const PageSignalsDef = Html.component({
  name: "PageSignals",
  props: PageSignalsProps,
  model: PageSignalsModel,
  message: PageSignalsMessage,
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
      onChange: () => PageSignalsMessage.SawSidebar(),
    },
  },
});

const sidebarOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >
): Option.Option<ShellSidebar> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

export const notificationTagOf = (
  sidebar: Option.Option<ShellSidebar>,
  threadId: ThreadId
): Option.Option<ThreadId> =>
  Option.flatMap(sidebar, (shown) =>
    Option.map(findThread(shown, threadId), (thread) =>
      Option.match(thread.lineage, {
        onNone: () => threadId,
        onSome: (lineage) => lineage.rootThreadId,
      })
    )
  );

const samePresence = Schema.toEquivalence(TabPresence);

type SignalCommand =
  | ReturnType<typeof ShowAttention.make>
  | ReturnType<typeof CloseThreadNotifications.make>
  | ReturnType<typeof SharePresence.make>
  | ReturnType<typeof ArmChime.make>
  | ReturnType<typeof PlayChime.make>;

export const signalsOf = (
  model: PageSignalsModel,
  props: PageSignalsProps,
  sidebar: Option.Option<ShellSidebar>
): readonly [PageSignalsModel, ReadonlyArray<SignalCommand>] => {
  const shown = props.openThread;
  const chimes = props.sounds === "on";
  const presence: TabPresence = {
    brainId: props.brainId,
    visible: model.visible,
    threadId: shown,
    chimes,
  };
  const count = Option.map(sidebar, (loaded) => loaded.needsYouCount);
  const closeTag = model.visible
    ? Option.flatMap(shown, (threadId) => notificationTagOf(sidebar, threadId))
    : Option.none();
  const heard = Option.match(
    Option.all({ loaded: sidebar, before: model.attention }),
    {
      onNone: (): ReadonlyArray<Chime> => [],
      onSome: ({ loaded, before }) => chimesOf(before, loaded),
    }
  );

  const commands: Array<SignalCommand> = [
    ...Option.toArray(count)
      .filter((shownCount) => !Option.contains(model.shownCount, shownCount))
      .map((shownCount) => ShowAttention.make({ count: shownCount })),
    ...Option.toArray(closeTag)
      .filter((tag) => !Option.contains(model.closedFor, tag))
      .map((tag) => CloseThreadNotifications.make({ tag })),
    ...(Option.exists(model.presence, (shared) =>
      samePresence(shared, presence)
    )
      ? []
      : [SharePresence.make({ presence })]),
    ...(model.armed === chimes ? [] : [ArmChime.make({ on: chimes })]),
    ...(chimes && heard.length > 0
      ? [PlayChime.make({ chimes: heard, here: presence })]
      : []),
  ];

  return [
    {
      visible: model.visible,
      shownCount: Option.orElse(count, () => model.shownCount),
      closedFor: closeTag,
      presence: Option.some(presence),
      armed: chimes,
      attention: Option.orElse(
        Option.map(sidebar, attentionOf),
        () => model.attention
      ),
    },
    commands,
  ];
};

export const PageSignalsNoDeps = PageSignalsDef.make({
  init: () => ({
    visible: true,
    shownCount: Option.none(),
    closedFor: Option.none(),
    presence: Option.none(),
    armed: false,
    attention: Option.none(),
  }),
  update: {
    SawSidebar: ($) => {
      const [next, commands] = signalsOf(
        $.model,
        $.props,
        sidebarOf($.queries.sidebar)
      );

      return $.set(next).run(...commands);
    },
    ChangedPage: ($) => {
      const [next, commands] = signalsOf(
        $.model,
        $.props,
        sidebarOf($.queries.sidebar)
      );

      return $.set(next).run(...commands);
    },
    ChangedVisibility: ($, { visible }) => {
      const [next, commands] = signalsOf(
        { ...$.model, visible },
        $.props,
        sidebarOf($.queries.sidebar)
      );

      return $.set(next).run(...commands);
    },
  },
  subscriptions: ({ props }) => [
    HtmlSubscription.onVisibility((visible) =>
      PageSignalsMessage.ChangedVisibility({ visible })
    ),
    Subscription.make(
      "page-signals/page",
      [
        formatRoute(props.route),
        Option.getOrElse(props.openThread, () => ""),
        props.sounds,
      ],
      () => Stream.make(PageSignalsMessage.ChangedPage())
    ),
  ],
  head: ({ props, queries }) => [
    Head.title(
      titleOf(sidebarOf(queries.sidebar), props.route, props.activeProject)
    ),
  ],
  view: (h) => h.span.attrs({ "data-slot": "page-signals", hidden: "" }),
});

export const PageSignals = Component.provide(PageSignalsNoDeps, [
  pageSignalCommands.pipe(Layer.provide(BrowserSignals.layerBrowser)),
]);

export const AttentionClearedNoDeps = Html.component({
  name: "AttentionCleared",
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
}).make({
  init: ($) => $.set({}).run(ShowAttention.make({ count: 0 })),
  update: {},
  view: (h) => h.span.attrs({ "data-slot": "attention-cleared", hidden: "" }),
});

export const AttentionCleared = Component.provide(AttentionClearedNoDeps, [
  ShowAttention.layer.pipe(Layer.provide(BrowserSignals.layerBrowser)),
]);
