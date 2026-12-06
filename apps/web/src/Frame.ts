// The app's frame (ADR 0040, plan look track L0; the only views since the cutover, plan 7A), drawn
// under the headless owners the root places around it (settings, push, attachments), so every
// component it binds reads them: a bound child resolves its reads and Layers from its parent, so the
// frame, not the root above the owners, binds the composer, the two thread pages and the request
// card. Its props are the root Model; it keeps no state, and what its children and its own markup
// report goes up as `FrameEvents`, each the root Message of the same name.
//
// The shell (L6, `shell/Layout.ts`) places the frame's slots: the notice bar, the routed page (the
// hero and the composer, the settings page, or not found), the usage page, the thread page with the
// chat header's diff toggle and the composer's lane under it, and the scratch overlay's thread and
// composer. The one composer is placed in at most one slot: at the scratch overlay's foot while that
// is shown (U-16), else on the hero and a draft's page or in a thread's lane. The settings page and
// the usage page are their own chunks (`Component.lazy`), so a cold load never fetches them.
//
// Each child's props are built from the root Model and kept the same object while what they say is
// unchanged, so a streamed frame of the transcript does not draw the composer again and a keystroke
// does not draw the thread page again (`View.test.ts`).

import "./tokens.css";
// The transcript's subagent rows (plan 6C), registered with the transcript as this chunk loads.
import "./timeline/SubagentRows.ts";
import type { ThreadId } from "@cairn/protocol/Ids";
import { Equal, Option, Predicate, Schema } from "effect";
import { Component, View } from "effect/ui";
import { Html } from "effect/ui/html";

import { approvalsDocumentOf } from "./card/Model.ts";
import type { RequestCardProps } from "./card/Model.ts";
import { RequestCardComponent } from "./card/View.ts";
import { composerContext } from "./composer/Context.ts";
import type { ComposerContext, ComposerProps } from "./composer/Model.ts";
import { retryDraftId } from "./composer/Update.ts";
import { ComposerComponent } from "./composer/View.ts";
import { hasClient, isLive } from "./connection/Reconnect.ts";
import { FrameEvents } from "./Message.ts";
import { contextOf as metersContextOf } from "./meters/Update.ts";
import type { Model, ShownThread } from "./Model.ts";
import { Model as ModelSchema } from "./Model.ts";
import { SettingsPage, UsagePage } from "./page/Chunks.ts";
import { launchFailureOf } from "./page/thread/LaunchFailure.ts";
import type { ThreadPageProps } from "./page/thread/Model.ts";
import { ThreadPageComponent } from "./page/thread/ThreadPage.ts";
import { headerControls } from "./page/thread/View.ts";
import { pushContextOf } from "./push/Context.ts";
import type { PushContext } from "./push/Model.ts";
import { parentBanner } from "./rollup/ParentBanner.ts";
import type { AppRoute } from "./Route.ts";
import { settingsContextOf } from "./settings/Context.ts";
import type { OwnerContext } from "./settings/Model.ts";
import { SettingsComponent } from "./settings/Settings.ts";
import { ShellComponent } from "./shell/Layout.ts";
import type { ShellProps } from "./shell/Layout.ts";
import { projectOf, threadRowOf } from "./ThreadRow.ts";
import { subagentRowsInput } from "./timeline/Subagents.ts";
import { banner } from "./ui/Banner.ts";
import { button, buttonDefaults } from "./ui/Button.ts";
import {
  isLaunching,
  queuedSendsFor,
  routedThreadId,
  scratchThreadId,
} from "./Update.ts";

// ---------------------------------------------------------------------------------------------
// Props kept the same object while unchanged

/** True when every field of `left` and `right` is the same value: `===`, or `Equal.equals`. */
const sameFields = <A extends object>(left: A, right: A): boolean => {
  const fields = Object.entries(left);
  const others = new Map<string, unknown>(Object.entries(right));

  return (
    fields.length === others.size &&
    fields.every(([key, value]) => {
      const other = others.get(key);

      return value === other || Equal.equals(value, other);
    })
  );
};

/**
 * Hands back the last value it was given while the next one says the same (`sameFields`), so a
 * child's props stay one object, and its parent's comparison ends at `===`.
 */
const keepSame = <A extends object>() => {
  const last = new Map<"last", A>();

  return (next: A): A => {
    const held = last.get("last");

    if (held !== undefined && sameFields(held, next)) {
      return held;
    }

    last.set("last", next);

    return next;
  };
};

const keepComposerContext = keepSame<ComposerContext>();

const keepComposerProps = keepSame<ComposerProps>();

const keepRoutedThread = keepSame<ThreadPageProps>();

const keepScratchThread = keepSame<ThreadPageProps>();

const keepRequestCard = keepSame<RequestCardProps>();

const keepShell = keepSame<ShellProps>();

const keepOwner = keepSame<OwnerContext>();

const keepPush = keepSame<PushContext>();

/** What the settings owner is told: the connection. */
export const ownerContextOf = (model: Model): OwnerContext =>
  keepOwner({
    epoch: model.connection.epoch,
    hasClient: hasClient(model.connection),
  });

/** What the push owner is told: the connection, the hello, the badge and the open threads. */
export const pushPropsOf = (model: Model): PushContext =>
  keepPush(
    pushContextOf({
      epoch: model.connection.epoch,
      hasClient: hasClient(model.connection),
      hello: model.hello,
      shell: model.shell,
      openThreadId: routedThreadId(model.route),
      scratchThreadId: model.scratch.threadId,
    })
  );

/** The view of the thread `page` shows, as the composer reads it. */
const viewOf = (page: ShownThread) => page.view;

/** The composer's props: its context, and the attachments' events and the root's requests. */
export const composerPropsOf = (model: Model): ComposerProps =>
  keepComposerProps({
    context: keepComposerContext(
      composerContext({
        route: model.route,
        epoch: model.connection.epoch,
        hasClient: hasClient(model.connection),
        live: isLive(model.connection),
        shell: model.shell,
        threadView: viewOf(model.thread),
        defaults: Option.map(model.hello, (hello) => hello.defaults),
        // The shown scratch overlay's composer is the one composer (U-16).
        scratch: model.scratch.isOpen
          ? Option.some({
              threadId: model.scratch.threadId,
              threadView: viewOf(model.scratchThread),
            })
          : Option.none(),
      })
    ),
    attachmentEvents: model.attachmentEvents,
    requests: model.composerRequests,
  });

/** The working directory of `threadId`: its worktree, or its project's root. */
const workspaceRootOf = (model: Model, threadId: Option.Option<ThreadId>) => {
  const row = Option.flatMap(threadId, (id) => threadRowOf(model.shell, id));

  return Option.orElse(
    Option.flatMap(row, (thread) => thread.worktreePath),
    () =>
      Option.map(
        Option.flatMap(row, (thread) => projectOf(model.shell, thread)),
        ({ workspaceRoot }) => workspaceRoot
      )
  );
};

/** A thread page's props for `threadId`, as the page `page` last reported it. */
const threadPropsOf = (
  model: Model,
  threadId: Option.Option<ThreadId>,
  page: ShownThread,
  toggleDiffSeq: number
): ThreadPageProps => ({
  threadId,
  epoch: model.connection.epoch,
  hasClient: hasClient(model.connection),
  launching: Option.exists(threadId, (id) => isLaunching(model, id)),
  workspaceRoot: workspaceRootOf(model, threadId),
  launchFailure: Option.flatMap(threadId, (id) =>
    launchFailureOf({
      row: threadRowOf(model.shell, id),
      retryDraftId,
      hasRetryDraft: (draftId) => model.retryDrafts.includes(draftId),
    })
  ),
  subagents: Option.flatMap(threadId, (id) =>
    subagentRowsInput(model.shell, id)
  ),
  queuedSends: queuedSendsFor(model, page, threadId),
  toggleDiffSeq,
});

/** The routed thread's page's props. */
export const routedThreadPropsOf = (model: Model): ThreadPageProps =>
  keepRoutedThread(
    threadPropsOf(
      model,
      routedThreadId(model.route),
      model.thread,
      model.toggleDiffSeq
    )
  );

/** The scratch thread's page's props: its thread while the overlay shows it. */
export const scratchThreadPropsOf = (model: Model): ThreadPageProps =>
  keepScratchThread(
    threadPropsOf(model, scratchThreadId(model), model.scratchThread, 0)
  );

/**
 * The request card's props. It counts a client only once the connection is Live, so a reconnect
 * re-checks the shown request's models on a socket that is up, not while it is still Syncing.
 */
export const requestCardPropsOf = (model: Model): RequestCardProps =>
  keepRequestCard({
    threadId: model.thread.threadId,
    approvals: approvalsDocumentOf(
      Option.map(model.thread.view, (view) => ({ view }))
    ),
    hasClient: isLive(model.connection),
    composer: model.composerActivity,
  });

/** What the shell is told: the root's context, the routed thread, and the root's requests. */
export const shellPropsOf = (model: Model): ShellProps => {
  const threadId = routedThreadId(model.route);

  return keepShell({
    shell: model.shell,
    route: model.route,
    hasClient: hasClient(model.connection),
    isLive: isLive(model.connection),
    defaults: Option.map(model.hello, (hello) => hello.defaults),
    draftProjectId: model.draftProjectId,
    connection: model.connection,
    holdThread: Option.flatMap(threadId, (id) => threadRowOf(model.shell, id)),
    openThread: Option.flatMap(
      Option.filter(model.thread.threadId, (id) =>
        Option.contains(threadId, id)
      ),
      (id) =>
        Option.map(model.thread.view, (view) => ({
          threadId: id,
          docs: view.docs,
          entries: view.entries,
        }))
    ),
    requests: model.shellRequests,
  });
};

// ---------------------------------------------------------------------------------------------
// The view

type H = Html.H<FrameEvents>;

/**
 * The notice bar above the page (U-13): what did not go or could not be kept (a turn the brain
 * refused, changes this device could not save), in the waiting tone, with Dismiss.
 */
const noticeBar = (h: H, notice: Option.Option<string>) =>
  Option.match(notice, {
    onNone: () => null,
    onSome: (title) =>
      h.div.class("shrink-0 px-(--space-3) pt-(--space-2)").children(
        banner(
          h,
          {
            tone: "waiting",
            mark: Option.none(),
            title,
            detail: Option.none(),
            actions: [
              button(
                h,
                {
                  ...buttonDefaults<FrameEvents>(),
                  variant: "ghost",
                  size: "small",
                  onClick: Option.some(FrameEvents.DismissedNotice()),
                },
                ["Dismiss"]
              ),
            ],
          },
          { "data-testid": "notice" }
        )
      ),
  });

const placeholder = (h: H, text: string) =>
  h.div
    .class("flex flex-1 items-center justify-center p-(--space-6) text-ink-2")
    .children(text);

const NO_ENTRIES: ReadonlyArray<never> = [];

/** The chat header's controls over the routed thread: the diff toggle. */
const threadControls = (h: H, thread: ShownThread) =>
  headerControls(h, {
    diffOpen: thread.diffOpen,
    threadId: thread.threadId,
    older: thread.older,
    entries: Option.match(thread.view, {
      onNone: () => NO_ENTRIES,
      onSome: (view) => view.entries,
    }),
    onToggle: FrameEvents.ClickedDiffToggle(),
  });

/** True while the composer is wanted on the routed page: the hero, or a draft's page. */
const isComposerPage = (route: AppRoute): boolean =>
  Predicate.isTagged(route, "Hero") || Predicate.isTagged(route, "Draft");

const FrameModel = Schema.Struct({});

/**
 * The frame: the root Model as props, the composer, the two thread pages and the request card
 * bound, the shell placed with its slots. Its events are the root's own Messages.
 */
export const FrameComponent = Html.component({
  name: "Frame",
  props: ModelSchema,
  model: FrameModel,
  message: FrameEvents,
  events: FrameEvents,
  restore: false,
  reads: {
    settings: { owner: SettingsComponent, optional: true },
  },
  children: ($) => ({
    composer: Component.child(ComposerComponent, {
      key: "composer",
      props: composerPropsOf($.props),
      onEmit: (event) => FrameEvents.GotComposerEvent({ event }),
    }),
    thread: Component.child(ThreadPageComponent, {
      key: "routed-thread",
      props: routedThreadPropsOf($.props),
      onEmit: (event) => FrameEvents.GotThreadEvent({ event }),
    }),
    scratchThread: Component.child(ThreadPageComponent, {
      key: "scratch-thread",
      props: scratchThreadPropsOf($.props),
      onEmit: (event) => FrameEvents.GotScratchThreadEvent({ event }),
    }),
    requestCard: Component.child(RequestCardComponent, {
      key: "request-card",
      props: requestCardPropsOf($.props),
      onEmit: (event) => FrameEvents.GotRequestCardEvent({ event }),
    }),
  }),
}).make({
  init: ($) => $.set({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const model = h.props;
    const { route } = model;
    const scratchOpen = model.scratch.isOpen;
    const onThread = Predicate.isTagged(route, "Thread");

    // The one composer, placed once: the overlay's foot, the routed page, or the thread's lane.
    const composerOnPage = !scratchOpen && isComposerPage(route);
    const composerInLane = !scratchOpen && onThread;

    const page = (() => {
      if (composerOnPage) {
        return h.children.composer();
      }

      if (Predicate.isTagged(route, "Settings")) {
        return SettingsPage(h, {
          props: settingsContextOf({
            epoch: model.connection.epoch,
            hasClient: hasClient(model.connection),
            isMac: model.isMac,
            shell: model.shell,
          }),
          fallback: (result) =>
            Predicate.isTagged(result, "Failure")
              ? placeholder(
                  h,
                  "The settings page could not load. Reload to try again."
                )
              : View.text(""),
        });
      }

      if (Predicate.isTagged(route, "NotFound")) {
        return placeholder(h, `Nothing lives at /${route.params["*"]}.`);
      }

      return null;
    })();

    const usage = Predicate.isTagged(route, "Usage")
      ? UsagePage(h, {
          props: metersContextOf({
            epoch: model.connection.epoch,
            hasClient: hasClient(model.connection),
            usage: Option.flatMap(
              Option.fromUndefinedOr(h.reads.settings),
              (settings) => settings.usage
            ),
            shell: model.shell,
          }),
          fallback: (result) =>
            Predicate.isTagged(result, "Failure")
              ? placeholder(
                  h,
                  "The usage page could not load. Reload to try again."
                )
              : View.text(""),
        })
      : null;

    // A local first: passed inline, the placements' requirements read as `any` (`slots` is
    // checked against the shell's slot names as it is inferred).
    const slots = {
      notice: noticeBar(h, model.notice),
      page,
      usage,
      thread: onThread
        ? h.div
            .class("flex min-h-0 flex-1 flex-col")
            .children(h.children.thread())
        : null,
      threadControls: onThread ? threadControls(h, model.thread) : null,
      // The parent banner while a subagent asks the user (plan 6D), the request card (plan 6A),
      // then the composer, which gives the card its slot on the phone while a request shows
      // (`card/card.css`).
      composerLane: onThread
        ? [
            parentBanner({ route, shell: model.shell }, h),
            h.children.requestCard(),
            composerInLane ? h.children.composer() : null,
          ]
        : null,
      scratchThread:
        scratchOpen && Option.isSome(model.scratch.threadId)
          ? h.children.scratchThread()
          : null,
      scratchComposer: scratchOpen ? h.children.composer() : null,
    };

    return ShellComponent(h, {
      props: shellPropsOf(model),
      onEmit: (event) => FrameEvents.GotShellEvent({ event }),
      slots,
    });
  },
});
