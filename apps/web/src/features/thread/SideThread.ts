import { BRAIN_KEY, BrainId, ThreadId } from "@cairn/domain/Ids";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { Effect, Option, Schema, Stream } from "effect";
import type { Layer } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Subscription, UiSchema } from "effect/ui";
import type { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import type { appServices } from "../../AppServices.ts";
import { ClientSettings, Settings } from "../../domain/ClientSettings.ts";
import type { DraftStore } from "../../domain/DraftStore.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { BrainHttp } from "../../queries/BrainHttp.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import type { BrainServices } from "../../queries/CairnUi.ts";
import { PanelRequest, PanelRequests, PanelTab } from "./PanelRequests.ts";
import { threadOf } from "./ThreadDetailResult.ts";
import { ThreadViewNoDeps } from "./ThreadView.ts";

export const SideThreadProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  title: Schema.String,
});

export type SideThreadProps = typeof SideThreadProps.Type;

export const SideThreadModel = Schema.Struct({
  settings: Schema.Option(Settings),
});

export const SideThreadMessage = UiSchema.TaggedEnum({
  GotSettings: { settings: Settings },
  ClickedOpenMain: {},
  OpenedThread: { threadId: ThreadId },
  GotRequest: { request: PanelRequest },
  LeftMissingThread: {},
  Ignored: {},
});

export type SideThreadMessage = typeof SideThreadMessage.Type;

export const SideThreadEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
  Requested: { request: PanelRequest },
  Closed: {},
});

export type SideThreadEvent = typeof SideThreadEvents.Type;

export type ShellServices =
  | BrainServices
  | Layer.Success<typeof appServices>
  | ClientSettings
  | DraftStore
  | BrainHttp;

export const openInMainLabel = (title: string): string =>
  `Open ${title} in the main view`;

export const sideThreadSettings = Subscription.make(
  "side-thread-settings",
  Stream.unwrap(
    Effect.gen(function* () {
      const settings = yield* ClientSettings;

      return Stream.concat(Stream.fromEffect(settings.get), settings.changes);
    })
  ).pipe(Stream.map((settings) => SideThreadMessage.GotSettings({ settings })))
);

const ownedTab = (tab: PanelTab, threadId: ThreadId): Option.Option<PanelTab> =>
  PanelTab.match(tab, {
    Terminal: () => Option.none(),
    Work: () => Option.none(),
    Goal: () => Option.none(),
    Details: () => Option.none(),
    File: ({ owner, target }) =>
      Option.some(
        PanelTab.File({
          target,
          owner: Option.orElse(owner, () => Option.some(threadId)),
        })
      ),
    Changes: ({ focus, owner }) =>
      Option.some(
        PanelTab.Changes({
          focus,
          owner: Option.orElse(owner, () => Option.some(threadId)),
        })
      ),
    Attachment: () => Option.some(tab),
    Thread: () => Option.some(tab),
  });

export const forwardedRequest = (
  request: PanelRequest,
  threadId: ThreadId
): Option.Option<PanelRequest> =>
  PanelRequest.match(request, {
    ToggleVisibility: () => Option.none(),
    Open: ({ tab }) =>
      Option.map(ownedTab(tab, threadId), (owned) =>
        PanelRequest.Open({ tab: owned })
      ),
    Toggle: ({ tab }) =>
      Option.map(ownedTab(tab, threadId), (owned) =>
        PanelRequest.Toggle({ tab: owned })
      ),
  });

const childRequests = (threadId: ThreadId) =>
  Subscription.make("side-thread-requests", threadId, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const requests = yield* PanelRequests;

        return requests.requests(ThreadId.make(held));
      })
    ).pipe(Stream.map((request) => SideThreadMessage.GotRequest({ request })))
  );

const projectRootOf = (
  sidebar: Option.Option<ShellSidebar>,
  projectId: Option.Option<string>
): Option.Option<string> =>
  Option.flatMap(sidebar, (shown) =>
    Option.flatMap(projectId, (wanted) =>
      Option.map(
        Option.fromUndefinedOr(
          shown.projects.find((project) => project.projectId === wanted)
        ),
        (project): string => project.root
      )
    )
  );

const SideThreadDef = Html.component({
  name: "SideThread",
  props: SideThreadProps,
  model: SideThreadModel,
  message: SideThreadMessage,
  events: SideThreadEvents,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

export const SideThreadNoDeps = SideThreadDef.make({
  init: () => ({ settings: Option.none() }),
  update: {
    GotSettings: ($, { settings }) =>
      $.evolve({ settings: Option.some(settings) }),
    ClickedOpenMain: ($) =>
      $.emit(SideThreadEvents.OpenedThread({ threadId: $.props.threadId })),
    OpenedThread: ($, { threadId }) =>
      $.emit(SideThreadEvents.OpenedThread({ threadId })),
    GotRequest: ($, { request }) =>
      Option.match(forwardedRequest(request, $.props.threadId), {
        onNone: () => $.model,
        onSome: (forwarded) =>
          $.emit(SideThreadEvents.Requested({ request: forwarded })),
      }),
    LeftMissingThread: ($) => $.emit(SideThreadEvents.Closed()),
    Ignored: ($) => $.model,
  },
  subscriptions: ($) => [sideThreadSettings, childRequests($.props.threadId)],
  view: (h, model) => {
    const { props } = h;
    const sidebar = AsyncResult.isSuccess(h.queries.sidebar)
      ? h.queries.sidebar.value.state
      : Option.none();
    const projectId = Option.map(
      threadOf(h.queries.detail),
      (thread): string => thread.projectId
    );

    return h.div
      .attrs({ "data-slot": "side-thread", "data-thread": props.threadId })
      .class("flex min-h-0 flex-1 flex-col")
      .children(
        h.div
          .class(
            "flex h-9 shrink-0 items-center justify-end border-b border-stroke-1 px-(--space-2)"
          )
          .children(
            Button(
              h,
              {
                ...buttonDefaults<SideThreadMessage>(),
                variant: "ghost",
                size: "small",
                label: Option.some(openInMainLabel(props.title)),
                onPress: Option.some(SideThreadMessage.ClickedOpenMain()),
              },
              [Icon(h, "CornerUpRight", "small"), "Open in main view"]
            )
          ),
        Option.match(model.settings, {
          onNone: () =>
            h.p
              .class("p-(--space-4) text-ink-3", TYPE.ui)
              .children("Opening the thread"),
          onSome: (settings) =>
            ThreadViewNoDeps(h, {
              key: `beside:${props.threadId}`,
              props: {
                brainId: props.brainId,
                threadId: props.threadId,
                sendShortcut: settings.sendShortcut,
                followUp: settings.followUp,
                timestampFormat: settings.timestampFormat,
                toolVisibility: settings.toolVisibility,
                panel: "none",
                keyboardScope: "panel",
                overlayActive: false,
                isProjectThread: false,
                projectRoot: projectRootOf(sidebar, projectId),
              },
              onEmit: {
                OpenedThread: ({ threadId }) =>
                  SideThreadMessage.OpenedThread({ threadId }),
                OpenedRequest: ({ threadId }) =>
                  SideThreadMessage.OpenedThread({ threadId }),
                LeftMissingThread: () => SideThreadMessage.LeftMissingThread(),
                ToggledPanel: () => SideThreadMessage.Ignored(),
                Replaced: ({ threadId }) =>
                  SideThreadMessage.OpenedThread({ threadId }),
              },
            }),
        })
      );
  },
});

export const SideThreadMount: Component.Mountable<
  SideThreadProps,
  SideThreadEvent,
  ShellServices
> = SideThreadNoDeps;
