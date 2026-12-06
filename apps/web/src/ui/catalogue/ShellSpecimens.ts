// The shell's specimens in the look catalogue (plan look track L6): the rail, the project's
// sidebar list with its project thread and managed threads, the list of a project with no project
// thread, the chat header on the project thread and on a managed thread, the hold banners, the
// scratch overlay empty and holding a thread (with the real composer, U-16), the refresh confirm
// and the usage page, each over the shell fixture (`shell/ShellFixtures.ts`), so
// `judges/look-rules.ts` holds them to the rules. Their Messages go nowhere: the catalogue shows
// states, it does not run the shell.
//
// The shell's views send the shell's Messages and the composer's the composer's, so each is drawn
// by a small component of its own (`ShellSpecimen`, `ScratchComposer`) whose `update` keeps
// nothing. The composer's tray reads the attachments component, so each scratch specimen places
// one above its composer; whoever mounts the catalogue provides its Commands' Layers.

import { shellRow } from "@cairn/client-logic/ShellRowTestKit";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Option, Schema } from "effect";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

import { AttachmentsComponent } from "../../attachments/Attachments.ts";
import {
  composerOn,
  loadedAttachments,
} from "../../composer/ComposerFixtures.ts";
import { draftKey } from "../../composer/Drafts.ts";
import { Message as ComposerMessage } from "../../composer/Message.ts";
import {
  ComposerTarget,
  Model as ComposerModel,
} from "../../composer/Model.ts";
import { view as composerView } from "../../composer/View.ts";
import { AppRoute } from "../../Route.ts";
import {
  chatHeaderBand,
  headerActions,
  headerLead,
} from "../../shell/Header.ts";
import * as Hold from "../../shell/Hold.ts";
import { Message as ShellMessage } from "../../shell/Message.ts";
import type { Model as ShellModel } from "../../shell/Model.ts";
import { rail } from "../../shell/Rail.ts";
import type { RailDirection } from "../../shell/Rail.ts";
import { refreshConfirm } from "../../shell/Refresh.ts";
import {
  scratchBody,
  scratchHeadExtras,
  scratchSheet,
} from "../../shell/Scratch.ts";
import {
  DEV,
  MANAGED,
  MYR,
  onProjectThread,
  PROJECT_THREAD,
  SCRATCH_THREAD,
  SHELL,
  shellModelOn,
} from "../../shell/ShellFixtures.ts";
import { sidebarList } from "../../shell/Sidebar.ts";
import {
  headerContentOf,
  railBubblesOf,
  scratchKeysOf,
  sidebarContentOf,
} from "../../shell/View.ts";
import { TYPE } from "../Classes.ts";
import { classNames } from "../ClassNames.ts";
import { sheet } from "../Sheet.ts";

/** The favicon the catalogue shows for the project with one: Cairn's own icon, served by Vite. */
const CATALOGUE_FAVICON = "/icons/icon.svg";

type SH = Html.H<ShellMessage>;

const BOX =
  "relative flex overflow-hidden rounded-(--radius-medium) border border-stroke-1 bg-surface-ground";

const railOf = (h: SH, model: ShellModel, direction: RailDirection) =>
  rail(
    h,
    direction,
    railBubblesOf(model).map((bubble) =>
      bubble.project.id === DEV
        ? { ...bubble, faviconUrl: CATALOGUE_FAVICON }
        : bubble
    )
  );

const header = (h: SH, model: ShellModel) => {
  const content = headerContentOf(model);

  return h.div
    .class(classNames(BOX, "w-full flex-col"))
    .children(
      chatHeaderBand(h, [headerLead(h, content), headerActions(h, content)])
    );
};

/** The scratch overlay's Model, empty or holding the scratch thread. */
const scratchShell = (hasThread: boolean): ShellModel => ({
  ...onProjectThread,
  scratch: hasThread
    ? { isOpen: true, threadId: Option.some(SCRATCH_THREAD), isBusy: false }
    : { ...onProjectThread.scratch, isOpen: true },
});

const scratchHead = (h: SH, hasThread: boolean) => {
  const shell = scratchShell(hasThread);

  return scratchHeadExtras(h, shell.scratch, scratchKeysOf(shell));
};

/** What a shell specimen draws, by name. */
const DRAW_NAMES = [
  "rail",
  "rail-row",
  "sidebar",
  "sidebar-no-project-thread",
  "header-project-thread",
  "header-managed",
  "refresh",
  "scratch-empty-head",
  "scratch-thread-head",
] as const;

const DrawName = Schema.Literals(DRAW_NAMES);

type DrawName = typeof DrawName.Type;

const DRAWS: Readonly<Record<DrawName, (h: SH) => View.Content<ShellMessage>>> =
  {
    rail: (h) =>
      h.div
        .class(classNames(BOX, "h-64 w-fit"))
        .children(railOf(h, onProjectThread, "column")),
    "rail-row": (h) =>
      h.div
        .class(classNames(BOX, "w-full"))
        .children(railOf(h, onProjectThread, "row")),
    sidebar: (h) =>
      h.div
        .class(classNames(BOX, "h-[38rem] w-full max-w-80"))
        .children(sidebarList(h, sidebarContentOf(onProjectThread))),
    "sidebar-no-project-thread": (h) =>
      h.div.class(classNames(BOX, "h-80 w-full max-w-80")).children(
        sidebarList(
          h,
          sidebarContentOf({
            ...shellModelOn(AppRoute.Hero()),
            selectedProjectId: Option.some(MYR),
          })
        )
      ),
    "header-project-thread": (h) => header(h, onProjectThread),
    "header-managed": (h) =>
      header(
        h,
        shellModelOn(
          AppRoute.Thread({
            params: { threadId: MANAGED[0]?.id ?? PROJECT_THREAD },
          })
        )
      ),
    refresh: (h) =>
      h.div.class(classNames(BOX, "h-[26rem] w-full")).children(
        refreshConfirm(
          h,
          Option.some({
            projectId: SHELL.projects[0]?.id ?? DEV,
            replaces: PROJECT_THREAD,
            text: "Pick up the look track from L7.",
            isSending: false,
            failure: Option.none(),
          }),
          "cairn",
          "contained"
        )
      ),
    "scratch-empty-head": (h) => scratchHead(h, false),
    "scratch-thread-head": (h) => scratchHead(h, true),
  };

/** One shell view over the fixture, by name; what it sends is dropped. */
const ShellSpecimen = Html.component({
  name: "LookShellSpecimen",
  props: Schema.Struct({ draw: DrawName }),
  model: Schema.Null,
  message: ShellMessage,
  restore: false,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => DRAWS[h.props.draw](h),
});

/**
 * The real composer on the scratch target, with the catalog, skills and drafts loaded and no
 * attachments; what it sends is dropped, so it shows its first state.
 */
const ScratchComposer = Html.component({
  name: "LookScratchComposer",
  props: Schema.Struct({ hasThread: Schema.Boolean }),
  model: ComposerModel,
  message: ComposerMessage,
  restore: false,
}).make({
  init: ($) =>
    composerOn(
      ComposerTarget.Scratch({
        threadId: $.props.hasThread
          ? Option.some(SCRATCH_THREAD)
          : Option.none(),
      })
    ),
  update: ($) => $.model,
  view: (h, model) => composerView(model, loadedAttachments, h, false),
});

const transcript = <M>(h: Html.H<M>) =>
  h.div
    .class(
      "flex flex-1 flex-col justify-end gap-(--space-3) overflow-y-auto p-(--space-4)"
    )
    .children(
      h.p
        .class(
          classNames(
            "self-end rounded-(--radius-large) border border-stroke-1 bg-surface-raised px-(--space-3) py-(--space-2) text-ink-1",
            TYPE.body
          )
        )
        .children("What does fsync promise on ext4?"),
      h.p
        .class(classNames("text-ink-1", TYPE.body))
        .children(
          "That the file's data and metadata reached the device. A new file's directory entry needs its own fsync on the directory."
        )
    );

/** The scratch overlay as a specimen: the sheet in a box, its transcript, and the real composer. */
const scratchSpecimen = <M>(
  h: Html.H<M>,
  ignore: M,
  state: string,
  hasThread: boolean
) => {
  const composer = composerOn(
    ComposerTarget.Scratch({
      threadId: hasThread ? Option.some(SCRATCH_THREAD) : Option.none(),
    })
  );

  return h.div.class(classNames(BOX, "h-[30rem] w-full")).children(
    sheet(
      h,
      {
        ...scratchSheet([
          ShellSpecimen(h, {
            key: `look-shell-${state}-head`,
            props: {
              draw: hasThread ? "scratch-thread-head" : "scratch-empty-head",
            },
          }),
        ]),
        onClose: Option.some(ignore),
      },
      [
        scratchBody(h, hasThread ? Option.some(transcript(h)) : Option.none()),
        AttachmentsComponent(h, {
          key: `look-shell-${state}-attachments`,
          props: { draftKey: draftKey(composer) },
          view: () =>
            ScratchComposer(h, {
              key: `look-shell-${state}-composer`,
              props: { hasThread },
            }),
        }),
      ],
      []
    )
  );
};

const heldRow = (overrides: Partial<ThreadShell>) =>
  Option.some(
    shellRow(5, {
      title: "Steps panel projection",
      ...overrides,
    })
  );

const HOLDS: ReadonlyArray<{
  readonly state: string;
  readonly caption: string;
  readonly model: Hold.Model;
}> = [
  {
    state: "hold-limited",
    caption: "The hold banner: a spent plan window",
    model: {
      ...Hold.initial,
      thread: heldRow({
        activity: "failed",
        lastErrorClass: Option.some("usage_limit"),
      }),
    },
  },
  {
    state: "hold-slot",
    caption: "The hold banner: waiting for a Claude slot",
    model: {
      ...Hold.initial,
      thread: heldRow({
        activity: "running",
        waitingFor: "claude_slot",
      }),
    },
  },
];

/** The shell's specimens drawn by `ShellSpecimen`, with their captions, in order. */
const DRAWN: ReadonlyArray<{
  readonly state: DrawName;
  readonly caption: string;
}> = [
  {
    state: "rail",
    caption: "The rail: a favicon edge to edge, letters, a mark that needs you",
  },
  { state: "rail-row", caption: "The rail across the phone's sheet" },
  {
    state: "sidebar",
    caption: "The project thread and the threads it manages, with the foot",
  },
  {
    state: "sidebar-no-project-thread",
    caption: "A project with no project thread yet",
  },
  {
    state: "header-project-thread",
    caption:
      "The header on the project thread: status, Refresh, the scratch thread",
  },
  { state: "header-managed", caption: "The header on a managed thread" },
  {
    state: "refresh",
    caption: "Refresh asks first, with the new thread's first message",
  },
];

/** Every shell specimen, for the catalogue to frame; `ignore` is where their closes go. */
export const shellSpecimens = <M>(h: Html.H<M>, ignore: M) => [
  ...DRAWN.map(({ caption, state }) => ({
    state: `shell/${state}`,
    caption,
    content: ShellSpecimen(h, {
      key: `look-shell-${state}`,
      props: { draw: state },
    }),
  })),
  {
    state: "shell/scratch-empty",
    caption: "The scratch thread before its first message, with the composer",
    content: scratchSpecimen(h, ignore, "scratch-empty", false),
  },
  {
    state: "shell/scratch-thread",
    caption: "The scratch thread holding a thread, with the composer",
    content: scratchSpecimen(h, ignore, "scratch-thread", true),
  },
  ...HOLDS.map(({ caption, model, state }) => ({
    state: `shell/${state}`,
    caption,
    content: h.div.class("w-full").children(Hold.view(h, model)),
  })),
];
