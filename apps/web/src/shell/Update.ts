// The shell's update. The rail picks a project and opens its project thread, or a new draft
// in that project when it has none; a row opens its thread; the foot opens the usage and settings pages; the phone's sheet closes on any navigation.
// A refresh asks first, then launches the new project thread with `replaces` and opens it. The
// scratch overlay shows and hides on Cmd+J or Ctrl+J without losing its thread; its turns are the
// composer's (U-16), which hands back the thread its first message launched, and Clear deletes it.
// Every overlay is a dialog (`ui/Sheet.ts`) that moves focus in and out and takes its own
// Escape; the shell keeps only whether each is open. The work panel shows and
// hides from the header, keeps its state across threads but starts each thread's child groups at
// their first page, and stops one child at a time; a child shows Stopping until its row is at rest.
// The goal panel shows and hides from the header's goal chip (one side panel at a time: opening it
// closes the work panel, and the other way round), and sends one mark per criterion at a time.
// The rail's + bubble opens the add-project picker: a folder already a project selects it, any
// other is made a project and selected once the shell shows it. A project the draft hero's picker
// chooses is selected on the rail, and a thread a draft launched is followed once its row arrives.
// The "Previous" fold reads the selected project's earlier project threads whenever the project
// or its project thread changes, and opens one read only (ADR 0048). The project and thread menus
// open rename and remove dialogs whose commands go straight to the brain; removing the project
// the open thread is in goes back to the hero. The keys (`Keys.ts`, ADR 0050) open a new thread as
// ADR 0048 says and walk the rows the sidebar draws; the clock's ticks, the rows and the route keep
// the visits and the favicon's number current (`Visits.ts`).

import { newThreadOpens } from "@cairn/client-logic/ProjectThread";
import { resolveAdjacentThreadId } from "@cairn/client-logic/Sidebar";
import { LINEAGE_PAGE } from "@cairn/client-logic/ThreadLineage";
import { threadStatus } from "@cairn/client-logic/ThreadState";
import { ThreadId } from "@cairn/protocol/Ids";
import type { ProjectId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Array, Equal, Option, Predicate, Record, Schema } from "effect";
import { UiStruct } from "effect/ui";

import {
  draftHref,
  heroHref,
  settingsHref,
  threadHref,
  usageHref,
} from "../Route.ts";
import {
  BrowseFolders,
  CreateProject,
  DispatchManage,
  FetchPreviousThreads,
  DetectPlatform,
  LoadScratch,
  LookUpEarlierThread,
  PrepareDraft,
  PrepareProjectDraft,
  PrepareRefresh,
  PrepareScratchClear,
  MarkCriterion,
  ReadClock,
  SaveScratch,
  SelectAddedProject,
  StopChild,
  StopWorkflow,
} from "./Command.ts";
import type { ShellCommand } from "./Command.ts";
import {
  folderOf,
  openEarlierThreadOf,
  openThreadOf,
  previousKeyOf,
  projectAtFolder,
  projectThreadFor,
  railProjectsOf,
  selectedProjectOf,
  threadRoleOf,
  threadsOf,
} from "./Derived.ts";
import { drawnRowsOf } from "./Keys.ts";
import { Events, Message } from "./Message.ts";
import type { ShortcutCommand } from "./Message.ts";
import {
  FIRST_CHILD_ROWS,
  FolderListing,
  initialManagedList,
  initialPrevious,
  ManageAction,
  MenuTarget,
  ShellRequest,
  stopKeyOf,
} from "./Model.ts";
import type {
  AddProjectState,
  GoalPanelState,
  ManagedListState,
  ManageState,
  Model,
  PreviousState,
  QueuedShellRequest,
  ShellContext,
  WorkState,
} from "./Model.ts";
import { routedThreadIdOf, syncVisits } from "./Visits.ts";

/** The usage page's path. */
export const USAGE_PATH = usageHref();

/** A step's next model, the Commands it issues and the event it tells the root. */
export interface UpdateReturn {
  readonly model: Model;
  readonly commands?: ReadonlyArray<ShellCommand> | undefined;
  readonly event?: Events | undefined;
}

/** A step that tells the root nothing: the context told, or a request the root made. */
export interface InformReturn {
  readonly model: Model;
  readonly commands?: ReadonlyArray<ShellCommand> | undefined;
}

const isThreadId = Schema.is(ThreadId);

const routedThreadId = (context: ShellContext): Option.Option<string> =>
  Predicate.isTagged(context.route, "Thread")
    ? Option.some(context.route.params.threadId)
    : Option.none();

/** True while a child's row still has a run or a request: a Stop asked of it has not shown yet. */
const isStillLive = (context: ShellContext, threadId: string): boolean =>
  Option.exists(context.shell, (shell) =>
    shell.threads.some((thread) => {
      if (thread.id !== threadId) {
        return false;
      }

      const status = threadStatus(thread, Option.none());

      return status !== "ready" && status !== "failed";
    })
  );

/** The work panel after the context changed: Stopping clears once its child rests. */
const informWork = (
  work: WorkState,
  context: ShellContext,
  moved: boolean
): WorkState => {
  const stopping = work.stopping.filter((threadId) =>
    isStillLive(context, threadId)
  );

  if (!moved && stopping.length === work.stopping.length) {
    return work;
  }

  return UiStruct.evolve(work, {
    stopping: () => stopping,
    shownActive: (shown) => (moved ? FIRST_CHILD_ROWS : shown),
    shownPrevious: (shown) => (moved ? FIRST_CHILD_ROWS : shown),
    isPreviousOpen: (open) => (moved ? false : open),
    armedStop: (armed) => (moved ? Option.none() : armed),
  });
};

/** The rail's project of the open thread, when the shell holds the thread. */
const followedOf = (model: Model): Option.Option<ProjectId> =>
  Option.flatMap(openThreadOf(model), (thread) =>
    Option.map(
      Array.findFirst(
        railProjectsOf(model),
        (project) => project.id === thread.projectId
      ),
      (project) => project.id
    )
  );

/**
 * The context told, the rail following the route. A thread a draft just launched opens before the
 * shell holds it, so the rail follows it when its row arrives, not only when the route moves.
 */
const followRoute = (model: Model, context: ShellContext): Model => {
  const moved = !Equal.equals(
    routedThreadId(model.context),
    routedThreadId(context)
  );

  const work = informWork(model.work, context, moved);

  const next = UiStruct.evolve(model, {
    context: () => context,
    work: () => work,
  });

  const followed = followedOf(next);
  const arrived = Option.isNone(followedOf(model)) && Option.isSome(followed);
  const turned = moved || model.context.route._tag !== context.route._tag;

  if (!turned && !arrived) {
    return next;
  }

  return UiStruct.evolve(next, {
    isSheetOpen: (open) => (turned ? false : open),
    menu: (menu) => (turned ? Option.none() : menu),
    selectedProjectId: (selected) =>
      moved || arrived ? Option.orElse(followed, () => selected) : selected,
  });
};

/** The fold reading its first page again for `projectId` under `key`, keeping `isOpen`. */
const readPrevious = (
  model: Model,
  key: string,
  projectId: ProjectId,
  isOpen: boolean
): InformReturn => {
  const { previous } = model;
  const request = previous.request + 1;
  const sameProject = Option.contains(previous.projectId, projectId);

  return {
    model: UiStruct.evolve(model, {
      previous: () =>
        UiStruct.evolve(previous, {
          key: () => Option.some(key),
          projectId: () => Option.some(projectId),
          isOpen: () => sameProject && isOpen,
          rows: (rows) => (sameProject ? rows : Option.none()),
          isLoading: () => true,
          request: () => request,
          failure: () => Option.none(),
        }),
    }),
    commands: [
      FetchPreviousThreads.make({ request, projectId, after: Option.none() }),
    ],
  };
};

/**
 * Reads the selected project's earlier project threads when the project or its project thread
 * changed since the fold last read them (a refresh moves the mark), or when the connection came
 * back with nothing read yet or after a read that failed. Rows read for the same project stay
 * shown while the new page loads.
 */
const syncPrevious = (model: Model, before: ShellContext): InformReturn =>
  Option.match(previousKeyOf(model), {
    onNone: () => ({ model }),
    onSome: ({ key, projectId }) => {
      const { previous } = model;
      const changed = !Option.contains(previous.key, key);

      const reconnected =
        !before.hasClient &&
        (Option.isNone(previous.rows) || Option.isSome(previous.failure)) &&
        !previous.isLoading;

      if (!model.context.hasClient || (!changed && !reconnected)) {
        return { model };
      }

      return readPrevious(model, key, projectId, previous.isOpen);
    },
  });

/** Once the shell shows the folder just added, the rail selects its project as a click would. */
const findAwaitedProject = (model: Model): InformReturn =>
  Option.match(
    Option.flatMap(model.awaitedFolder, (folder) =>
      projectAtFolder(model, folder)
    ),
    {
      onNone: () => ({ model }),
      onSome: (project) => ({
        model: UiStruct.evolve(model, { awaitedFolder: () => Option.none() }),
        commands: [SelectAddedProject.make({ projectId: project.id })],
      }),
    }
  );

/** Whether the shell `context` holds `threadId`'s row. */
const holdsRow = (context: ShellContext, threadId: string): boolean =>
  Option.exists(context.shell, (shell) =>
    shell.threads.some((thread) => thread.id === threadId)
  );

/**
 * Forgets the scratch thread once its row leaves the shell (cleared from another tab or device), so
 * the next turn launches a new one rather than going to a deleted thread. A thread whose row has not
 * shown yet is kept: its launch may still be on its way.
 */
const forgetClearedScratch = (
  before: ShellContext,
  result: InformReturn
): InformReturn => {
  const { model } = result;

  return Option.match(
    Option.filter(
      model.scratch.threadId,
      (threadId) =>
        holdsRow(before, threadId) &&
        Option.isSome(model.context.shell) &&
        !holdsRow(model.context, threadId)
    ),
    {
      onNone: () => result,
      onSome: () => ({
        model: UiStruct.evolve(model, {
          scratch: (scratch) =>
            UiStruct.evolve(scratch, { threadId: () => Option.none() }),
        }),
        commands: Array.append(
          result.commands ?? [],
          SaveScratch.make({ threadId: Option.none() })
        ),
      }),
    }
  );
};

/**
 * Asks the brain about the routed thread when the live shell does not hold it and neither the fold
 * nor an earlier answer says it is an earlier project thread: a page reloaded or linked on one, from
 * any project. Asked once per thread, and again when the connection comes back. A launch the shell
 * has not shown yet is asked about too; the brain answers that it is not one.
 */
const syncEarlier = (model: Model, before: ShellContext): InformReturn => {
  const { context, previous } = model;

  const unknown = Option.filter(
    Option.filter(routedThreadId(context), isThreadId),
    (threadId) =>
      context.hasClient &&
      Option.isSome(context.shell) &&
      !holdsRow(context, threadId) &&
      Option.isNone(openEarlierThreadOf(model)) &&
      (!Option.contains(previous.askedAbout, threadId) || !before.hasClient)
  );

  return Option.match(unknown, {
    onNone: () => ({ model }),
    onSome: (threadId) => ({
      model: UiStruct.evolve(model, {
        previous: (fold) =>
          UiStruct.evolve(fold, { askedAbout: () => Option.some(threadId) }),
      }),
      commands: [LookUpEarlierThread.make({ threadId })],
    }),
  });
};

/**
 * The context told: the rail follows the route, finds a folder just added, lets go of a scratch
 * thread cleared elsewhere, reads the "Previous" fold and asks about a routed thread it cannot place.
 */
const informContext = (model: Model, context: ShellContext): InformReturn => {
  const told = forgetClearedScratch(
    model.context,
    findAwaitedProject(followRoute(model, context))
  );

  const read = syncPrevious(told.model, model.context);
  const asked = syncEarlier(read.model, model.context);

  return {
    model: asked.model,
    commands: Array.appendAll(
      Array.appendAll(told.commands ?? [], read.commands ?? []),
      asked.commands ?? []
    ),
  };
};

/** The visits and the favicon brought in line after a step, the step's Commands first. */
const withVisits = (
  model: Model,
  commands: InformReturn["commands"]
): InformReturn => {
  const synced = syncVisits(model);

  return {
    model: synced.model,
    commands: Array.appendAll(commands ?? [], synced.commands ?? []),
  };
};

/**
 * Takes what the root knows. When the route opens another thread, the rail follows it to its
 * project, and the phone's sheet closes; the visits and the favicon follow the rows and the route.
 * The first time, it reads which scratch thread this device held, the clock and the platform.
 */
export const inform = (model: Model, context: ShellContext): InformReturn => {
  const informed = informContext(model, context);
  const told = withVisits(informed.model, informed.commands);
  const found = told.commands ?? [];

  return model.started
    ? told
    : {
        model: UiStruct.evolve(told.model, { started: () => true }),
        commands: [
          LoadScratch.make(),
          ReadClock.make(),
          DetectPlatform.make(),
          ...found,
        ],
      };
};

const navigate = (model: Model, url: string): UpdateReturn => ({
  model: UiStruct.evolve(model, { isSheetOpen: () => false }),
  event: Events.RequestedNavigate({ url }),
});

/** The open thread, when it is its project's project thread: what a refresh replaces. */
const refreshableOf = (model: Model): Option.Option<ThreadShell> =>
  Option.filter(
    openThreadOf(model),
    (thread) => threadRoleOf(model, thread) === "project-thread"
  );

const confirmRefresh = (model: Model): UpdateReturn =>
  Option.match(
    Option.filter(
      model.refresh,
      (confirm) => !confirm.isSending && confirm.text.trim() !== ""
    ),
    {
      onNone: () => ({ model }),
      onSome: (confirm) =>
        Option.match(
          Array.findFirst(
            threadsOf(model),
            (thread) => thread.id === confirm.replaces
          ),
          {
            // Said on the confirm, the surface that asked, which keeps the typed message.
            onNone: () => ({
              model: UiStruct.evolve(model, {
                refresh: () =>
                  Option.some({
                    ...confirm,
                    failure: Option.some(
                      "That project thread is gone; open the project again to refresh it."
                    ),
                  }),
              }),
            }),
            onSome: (replaced) => ({
              model: UiStruct.evolve(model, {
                refresh: () =>
                  Option.some({
                    ...confirm,
                    isSending: true,
                    failure: Option.none(),
                  }),
              }),
              commands: [
                PrepareRefresh.make({
                  projectId: confirm.projectId,
                  replaces: confirm.replaces,
                  model: {
                    provider: replaced.provider,
                    modelId: replaced.modelId,
                  },
                  thinkingLevel: replaced.thinkingLevel,
                  runtimeMode: replaced.runtimeMode,
                  text: confirm.text.trim(),
                }),
              ],
            }),
          }
        ),
    }
  );

/**
 * Shows or hides the scratch overlay. Shown, it is a dialog that takes the keyboard (its composer's
 * editor) and gives it back when hidden; the phone's sidebar sheet closes under it.
 */
const setScratchOpen = (model: Model, isOpen: boolean): UpdateReturn => ({
  model: UiStruct.evolve(model, {
    scratch: (scratch) => UiStruct.evolve(scratch, { isOpen: () => isOpen }),
    isSheetOpen: (open) => (isOpen ? false : open),
  }),
});

/** Opens the project's first draft: a new one is minted, then the root gives it the project. */
const startProjectThread = (
  model: Model,
  projectId: ProjectId
): UpdateReturn => ({
  model: UiStruct.evolve(model, {
    selectedProjectId: () => Option.some(projectId),
    isSheetOpen: () => false,
  }),
  commands: [PrepareProjectDraft.make({ projectId })],
});

/** The work panel with `change` applied. */
const setWork = (
  model: Model,
  change: (work: WorkState) => WorkState
): UpdateReturn => ({
  model: UiStruct.evolve(model, { work: change }),
});

/**
 * The panel with no "Stop?" asked: a blur, the pause running out, a close, or any other press in
 * the panel lets the question go, since WebKit gives a tapped button no focus to lose (U-3).
 */
const disarmStop = (work: WorkState): WorkState =>
  UiStruct.evolve(work, { armedStop: () => Option.none() });

/** A row's Stop pressed once: it asks "Stop?" now, and any other row's question lets go (U-3). */
const armStop = (model: Model, key: string): UpdateReturn =>
  setWork(model, (work) =>
    UiStruct.evolve(work, { armedStop: () => Option.some(key) })
  );

/** The sidebar's managed list with `change` applied. */
const setManagedList = (
  model: Model,
  change: (list: ManagedListState) => ManagedListState
): UpdateReturn => ({
  model: UiStruct.evolve(model, { managedList: change }),
});

/** The goal panel with `change` applied. */
const setGoal = (
  model: Model,
  change: (goal: GoalPanelState) => GoalPanelState
): UpdateReturn => ({
  model: UiStruct.evolve(model, { goal: change }),
});

/** Selects the project and opens its project thread, or a draft of its own when it has none. */
const openProject = (model: Model, projectId: ProjectId): UpdateReturn => {
  const picked = UiStruct.evolve(model, {
    selectedProjectId: () => Option.some(projectId),
    awaitedFolder: () => Option.none(),
    // Another project's list starts at its first page, its resting fold closed.
    managedList: (list) =>
      Option.contains(model.selectedProjectId, projectId)
        ? list
        : initialManagedList,
  });

  const target = Option.flatMap(
    Array.findFirst(
      railProjectsOf(model),
      (project) => project.id === projectId
    ),
    (project) => projectThreadFor(model, project)
  );

  // A project with no project thread opens a draft of its own, never the hero's fallback.
  return Option.match(target, {
    onNone: () => startProjectThread(picked, projectId),
    onSome: (thread) => navigate(picked, threadHref(thread.id)),
  });
};

/** The add-project picker with `change` applied, while it is open. */
const setAddProject = (
  model: Model,
  change: (state: AddProjectState) => AddProjectState
): UpdateReturn => ({
  model: UiStruct.evolve(model, {
    addProject: (open) => Option.map(open, change),
  }),
});

/** The picker listing `path` (the home folder when none); a listing still out is dropped. */
const browseFolders = (
  model: Model,
  state: AddProjectState,
  path: Option.Option<string>
): UpdateReturn => {
  const request = model.folderRequests + 1;

  return {
    model: UiStruct.evolve(model, {
      folderRequests: () => request,
      addProject: () =>
        Option.some({
          ...state,
          listing: FolderListing.Loading({ path }),
          request,
        }),
    }),
    commands: [BrowseFolders.make({ request, path })],
  };
};

/** True when `request` is the listing the open picker waits for. */
const isAwaitedListing = (model: Model, request: number): boolean =>
  Option.exists(model.addProject, (state) => state.request === request);

/** True when the open picker's create on its way is `folder`'s. */
const isAddingFolder = (model: Model, folder: string): boolean =>
  Option.exists(model.addProject, (state) =>
    Option.contains(state.adding, folder)
  );

/**
 * Adds the picker's folder: a folder that is already a project selects that project instead, and
 * any other goes to the brain, which checks it and makes the project.
 */
const submitAddProject = (model: Model): UpdateReturn =>
  Option.match(
    Option.filter(model.addProject, (state) => Option.isNone(state.adding)),
    {
      onNone: () => ({ model }),
      onSome: (state) => {
        const folder = folderOf(state.folder, state.home);

        if (folder === "") {
          return { model };
        }

        return Option.match(projectAtFolder(model, folder), {
          onSome: (project) =>
            openProject(
              UiStruct.evolve(model, { addProject: () => Option.none() }),
              project.id
            ),
          onNone: () => ({
            model: UiStruct.evolve(model, {
              addProject: () =>
                Option.some({
                  ...state,
                  adding: Option.some(folder),
                  failure: Option.none(),
                }),
            }),
            commands: [CreateProject.make({ folder })],
          }),
        });
      },
    }
  );

/**
 * Opens the add-project picker at the home folder: the rail's + bubble, or the hero's Add project
 * through the root. Its dialog takes focus on its first control, not its field, so a phone's
 * keyboard stays down while the user browses.
 */
export const openAddProject = (model: Model): InformReturn => {
  const request = model.folderRequests + 1;

  return {
    model: UiStruct.evolve(model, {
      folderRequests: () => request,
      isSheetOpen: () => false,
      refresh: () => Option.none(),
      addProject: () =>
        Option.some({
          folder: "",
          listing: FolderListing.Loading({ path: Option.none() }),
          request,
          home: Option.flatMap(model.addProject, (state) => state.home),
          adding: Option.none(),
          failure: Option.none(),
        }),
    }),
    commands: [BrowseFolders.make({ request, path: Option.none() })],
  };
};

/** The draft hero's picker chose `projectId`: the rail and the list follow it, with no navigation. */
export const followDraftProject =
  (projectId: ProjectId) =>
  (model: Model): InformReturn => ({
    model: UiStruct.evolve(model, {
      selectedProjectId: () => Option.some(projectId),
    }),
  });

/**
 * The thread the scratch overlay's composer just launched is the overlay's: held, saved on this
 * device, and counted on the favicon (U-16).
 */
export const adoptScratchThread =
  (threadId: ThreadId) =>
  (model: Model): InformReturn => {
    if (Option.contains(model.scratch.threadId, threadId)) {
      return { model };
    }

    const adopted = UiStruct.evolve(model, {
      scratch: (scratch) =>
        UiStruct.evolve(scratch, { threadId: () => Option.some(threadId) }),
    });

    return withVisits(adopted, [
      SaveScratch.make({ threadId: Option.some(threadId) }),
    ]);
  };

/**
 * A scratch launch that did not start leaves no thread: the overlay lets `threadId` go, so the next
 * turn launches a new one. Its words are back in the composer's scratch draft.
 */
export const forgetScratchLaunch =
  (threadId: ThreadId) =>
  (model: Model): InformReturn => {
    if (!Option.contains(model.scratch.threadId, threadId)) {
      return { model };
    }

    const forgotten = UiStruct.evolve(model, {
      scratch: (scratch) =>
        UiStruct.evolve(scratch, { threadId: () => Option.none() }),
    });

    return withVisits(forgotten, [
      SaveScratch.make({ threadId: Option.none() }),
    ]);
  };

/** Which menu `target` is, so a second click on its button closes it. */
const menuKeyOf = (target: MenuTarget): string =>
  MenuTarget.match(target, {
    Project: ({ projectId }) => `project:${projectId}`,
    Thread: ({ threadId }) => `thread:${threadId}`,
  });

/** The "Previous" fold with `change` applied. */
const setPrevious = (
  model: Model,
  change: (previous: PreviousState) => PreviousState
): UpdateReturn => ({
  model: UiStruct.evolve(model, { previous: change }),
});

/**
 * The fold's header: shows or hides the rows. Opening a fold whose last read failed reads it
 * again, as its failure line says.
 */
const openPrevious = (model: Model): UpdateReturn => {
  const { previous } = model;

  const retry =
    !previous.isOpen &&
    Option.isSome(previous.failure) &&
    !previous.isLoading &&
    model.context.hasClient;

  return Option.match(
    Option.filter(
      Option.all({ key: previous.key, projectId: previous.projectId }),
      () => retry
    ),
    {
      onNone: () =>
        setPrevious(model, (current) =>
          UiStruct.evolve(current, { isOpen: (open) => !open })
        ),
      onSome: ({ key, projectId }) => readPrevious(model, key, projectId, true),
    }
  );
};

/** Reads the fold's next page, after the rows it shows. */
const morePrevious = (model: Model): UpdateReturn => {
  const { previous } = model;

  const after = Option.flatMap(previous.rows, (rows) => rows.next);

  if (previous.isLoading || Option.isNone(after)) {
    return { model };
  }

  return Option.match(previous.projectId, {
    onNone: () => ({ model }),
    onSome: (projectId) => {
      const request = previous.request + 1;

      return {
        model: UiStruct.evolve(model, {
          previous: (current) =>
            UiStruct.evolve(current, {
              isLoading: () => true,
              request: () => request,
              failure: () => Option.none(),
            }),
        }),
        commands: [FetchPreviousThreads.make({ request, projectId, after })],
      };
    },
  });
};

/** The name a rename starts from: the project's or the thread's as the shell holds it. */
const currentNameOf = (model: Model, action: ManageAction): string =>
  ManageAction.match(action, {
    RenameProject: ({ projectId }) =>
      Option.getOrElse(
        Option.map(
          Array.findFirst(
            railProjectsOf(model),
            (project) => project.id === projectId
          ),
          (project) => project.title
        ),
        () => ""
      ),
    RemoveProject: () => "",
    RenameThread: ({ threadId }) =>
      Option.getOrElse(
        Option.map(
          Array.findFirst(threadsOf(model), (thread) => thread.id === threadId),
          (thread) => thread.title
        ),
        () => ""
      ),
  });

/** The open dialog with `change` applied. */
const setManage = (
  model: Model,
  change: (manage: ManageState) => ManageState
): UpdateReturn => ({
  model: UiStruct.evolve(model, {
    manage: (open) => Option.map(open, change),
  }),
});

/** Sends the open dialog's rename or remove; an empty name is refused here. */
const confirmManage = (model: Model): UpdateReturn =>
  Option.match(
    Option.filter(model.manage, (manage) => !manage.isSending),
    {
      onNone: () => ({ model }),
      onSome: (manage) => {
        const text = manage.text.trim();
        const isRemove = Predicate.isTagged(manage.action, "RemoveProject");

        if (!isRemove && text === "") {
          return setManage(model, (current) => ({
            ...current,
            failure: Option.some("A name cannot be empty."),
          }));
        }

        return {
          model: UiStruct.evolve(model, {
            manage: () =>
              Option.some({
                ...manage,
                isSending: true,
                failure: Option.none(),
              }),
          }),
          commands: [DispatchManage.make({ action: manage.action, text })],
        };
      },
    }
  );

/** Whether the route shows a page of `projectId`: one of its threads, live or earlier. */
const showsProject = (model: Model, projectId: ProjectId): boolean =>
  Option.exists(
    Option.orElse(openThreadOf(model), () => openEarlierThreadOf(model)),
    (thread) => thread.projectId === projectId
  );

/** The brain took the change; a removed project's page goes back to the hero. */
const completeManage = (model: Model, action: ManageAction): UpdateReturn => {
  const closed = UiStruct.evolve(model, { manage: () => Option.none() });

  return ManageAction.match(action, {
    RenameProject: () => ({ model: closed }),
    RenameThread: () => ({ model: closed }),
    RemoveProject: ({ projectId }) => {
      const left = UiStruct.evolve(closed, {
        selectedProjectId: (selected) =>
          Option.filter(selected, (id) => id !== projectId),
        previous: (previous) =>
          Option.contains(previous.projectId, projectId)
            ? initialPrevious
            : previous,
      });

      return showsProject(model, projectId)
        ? navigate(left, heroHref())
        : { model: left };
    },
  });
};

const closeAddProject = (model: Model): UpdateReturn => ({
  model: UiStruct.evolve(model, { addProject: () => Option.none() }),
});

/**
 * New thread (ADR 0048): the project thread of the project the sidebar shows, when it has one; a
 * project with none gets a draft of its own, as a click on its rail bubble does; with no folder
 * project at all, a new draft.
 */
const openNewThread = (model: Model): UpdateReturn => {
  const projects = Option.match(model.context.shell, {
    onNone: () => [],
    onSome: (shell) => shell.projects,
  });

  const selected = Option.map(
    selectedProjectOf(model),
    (project) => project.id
  );

  return Option.match(newThreadOpens(projects, selected), {
    onNone: () =>
      Option.match(selected, {
        onNone: () => ({ model, commands: [PrepareDraft.make()] }),
        onSome: (projectId) => startProjectThread(model, projectId),
      }),
    onSome: (threadId) =>
      Option.contains(routedThreadIdOf(model), threadId)
        ? { model }
        : navigate(model, threadHref(threadId)),
  });
};

/** A thread row: open its thread. */
const openThread = (model: Model, threadId: ThreadId): UpdateReturn =>
  navigate(model, threadHref(threadId));

/** An earlier project thread's row: open it read only, holding its row for its header and page. */
const openEarlierThread = (model: Model, thread: ThreadShell): UpdateReturn =>
  navigate(
    UiStruct.evolve(model, {
      previous: (previous) =>
        UiStruct.evolve(previous, { opened: () => Option.some(thread) }),
    }),
    threadHref(thread.id)
  );

/** Previous or Next thread: the row above or below the open thread, as the sidebar draws them. */
const traverse = (
  model: Model,
  direction: "previous" | "next"
): UpdateReturn => {
  const rows = drawnRowsOf(model);

  const target = Option.flatMap(
    resolveAdjacentThreadId({
      threadIds: rows.map((row) => row.threadId),
      currentThreadId: Option.map(routedThreadIdOf(model), String),
      direction,
    }),
    (threadId) => Array.findFirst(rows, (row) => row.threadId === threadId)
  );

  return Option.match(target, {
    onNone: () => ({ model }),
    // The row opens as a click on it would.
    onSome: (row) =>
      Option.match(row.earlier, {
        onNone: () => openThread(model, row.threadId),
        onSome: (thread) => openEarlierThread(model, thread),
      }),
  });
};

/** What each key binding does. */
const SHORTCUTS: Readonly<
  Record<ShortcutCommand, (model: Model) => UpdateReturn>
> = {
  "chat.new": openNewThread,
  "thread.previous": (model) => traverse(model, "previous"),
  "thread.next": (model) => traverse(model, "next"),
};

const step = (model: Model, message: Message): UpdateReturn =>
  Message.match(message, {
    Ticked: ({ nowMs }) =>
      syncVisits(UiStruct.evolve(model, { nowMs: () => nowMs })),
    DetectedPlatform: ({ isMac }) => ({
      model: UiStruct.evolve(model, { isMac: () => isMac }),
    }),
    CompletedSetBadge: () => ({ model }),
    MintedVisit: ({ command }) => ({
      model,
      event: Events.RequestedDispatch({ command }),
    }),
    PressedShortcut: ({ command }) => SHORTCUTS[command](model),
    PreparedDraft: ({ draftId }) => navigate(model, draftHref(draftId)),

    ClickedProject: ({ projectId }) => openProject(model, projectId),

    ClickedAddProject: () => openAddProject(model),
    ChangedAddProjectFolder: ({ value }) =>
      setAddProject(model, (state) => ({
        ...state,
        folder: value,
        failure: Option.none(),
      })),
    ClickedBrowseFolder: ({ path }) =>
      Option.match(model.addProject, {
        onNone: () => ({ model }),
        onSome: (state) =>
          browseFolders(
            model,
            { ...state, folder: path, failure: Option.none() },
            Option.some(path)
          ),
      }),
    ReceivedFolders: ({ request, result }) =>
      isAwaitedListing(model, request)
        ? setAddProject(model, (state) => ({
            ...state,
            listing: FolderListing.Loaded({ result }),
            // The first listing, asked with no folder, is the home folder's.
            home: Option.orElse(state.home, () =>
              FolderListing.match(state.listing, {
                Loading: ({ path }) =>
                  Option.isNone(path)
                    ? Option.some(result.path)
                    : Option.none(),
                Loaded: () => Option.none(),
                Failed: () => Option.none(),
              })
            ),
          }))
        : { model },
    FailedFolders: ({ request, message: reason }) =>
      isAwaitedListing(model, request)
        ? setAddProject(model, (state) => ({
            ...state,
            listing: FolderListing.Failed({ message: reason }),
          }))
        : { model },
    SubmittedAddProject: () => submitAddProject(model),
    ClickedCancelAddProject: () => closeAddProject(model),
    // An add's answer reaches only the picker adding that folder: one the user closed (and maybe
    // reopened since) lets it go, and nothing opens.
    AddedProject: ({ folder }) => ({
      model: isAddingFolder(model, folder)
        ? UiStruct.evolve(model, {
            addProject: () => Option.none(),
            awaitedFolder: () => Option.some(folder),
          })
        : model,
    }),
    FailedAddProject: ({ folder, message: reason }) =>
      isAddingFolder(model, folder)
        ? setAddProject(model, (state) => ({
            ...state,
            adding: Option.none(),
            failure: Option.some(reason),
          }))
        : { model },
    FoundAddedProject: ({ projectId }) => openProject(model, projectId),

    ClickedThread: ({ threadId }) => openThread(model, threadId),
    ClickedStartProjectThread: ({ projectId }) =>
      startProjectThread(model, projectId),
    PreparedProjectDraft: ({ projectId, draftId }) => ({
      model,
      event: Events.RequestedProjectDraft({ projectId, draftId }),
    }),
    ClickedUsage: () => navigate(model, USAGE_PATH),
    ClickedSettings: () => navigate(model, settingsHref()),
    ClickedOpenSheet: () => ({
      model: UiStruct.evolve(model, { isSheetOpen: () => true }),
    }),
    ClickedCloseSheet: () => ({
      model: UiStruct.evolve(model, { isSheetOpen: () => false }),
    }),

    LoadedFavicon: ({ projectId }) => ({
      model: UiStruct.evolve(model, {
        favicons: (favicons) => Record.set(favicons, projectId, "loaded"),
      }),
    }),
    FailedFavicon: ({ projectId }) => ({
      model: UiStruct.evolve(model, {
        favicons: (favicons) => Record.set(favicons, projectId, "missing"),
      }),
    }),

    ClickedRefresh: () =>
      Option.match(refreshableOf(model), {
        onNone: () => ({ model }),
        onSome: (thread) => ({
          model: UiStruct.evolve(model, {
            refresh: () =>
              Option.some({
                projectId: thread.projectId,
                replaces: thread.id,
                text: "",
                isSending: false,
                failure: Option.none(),
              }),
          }),
        }),
      }),
    ChangedRefreshText: ({ value }) => ({
      model: UiStruct.evolve(model, {
        refresh: (refresh) =>
          Option.map(refresh, (confirm) => ({ ...confirm, text: value })),
      }),
    }),
    ClickedConfirmRefresh: () => confirmRefresh(model),
    ClickedCancelRefresh: () => ({
      model: UiStruct.evolve(model, { refresh: () => Option.none() }),
    }),
    PreparedRefresh: ({ item, threadId }) => ({
      model: UiStruct.evolve(model, {
        refresh: () => Option.none(),
      }),
      event: Events.RequestedOutbox({
        item,
        navigateTo: Option.some(threadHref(threadId)),
      }),
    }),

    PressedScratchShortcut: () => setScratchOpen(model, !model.scratch.isOpen),
    // An open overlay is a dialog, which takes its own Escape (`ui/Sheet.ts`).
    PressedEscape: () => ({
      model: UiStruct.evolve(model, { menu: () => Option.none() }),
    }),
    ClickedScratchButton: () => setScratchOpen(model, true),
    ClickedCloseScratch: () => setScratchOpen(model, false),
    ClickedClearScratch: () =>
      Option.match(model.scratch.threadId, {
        onNone: () => ({ model }),
        onSome: (threadId) =>
          model.scratch.isBusy
            ? { model }
            : {
                model: UiStruct.evolve(model, {
                  scratch: (scratch) =>
                    UiStruct.evolve(scratch, { isBusy: () => true }),
                }),
                commands: [PrepareScratchClear.make({ threadId })],
              },
      }),
    PreparedScratchClear: ({ item }) => ({
      model: UiStruct.evolve(model, {
        scratch: (scratch) =>
          UiStruct.evolve(scratch, {
            threadId: () => Option.none(),
            isBusy: () => false,
          }),
      }),
      commands: [SaveScratch.make({ threadId: Option.none() })],
      event: Events.RequestedOutbox({
        item,
        navigateTo: Option.none(),
      }),
    }),
    LoadedScratch: ({ threadId }) => ({
      model: UiStruct.evolve(model, {
        scratch: (scratch) =>
          Option.isSome(scratch.threadId)
            ? scratch
            : UiStruct.evolve(scratch, { threadId: () => threadId }),
      }),
    }),
    CompletedSaveScratch: () => ({ model }),
    // The root's props moved; the component caught the shell up before this step.
    ChangedProps: () => ({ model }),
    ChangedWidth: ({ isWide }) => ({
      model: UiStruct.evolve(model, { isWide: () => isWide }),
    }),

    ClickedWork: () => ({
      model: UiStruct.evolve(model, {
        work: (work) =>
          UiStruct.evolve(work, {
            isOpen: (open) => !open,
            armedStop: () => Option.none(),
          }),
        goal: (goal) =>
          model.work.isOpen
            ? goal
            : UiStruct.evolve(goal, { isOpen: () => false }),
      }),
    }),
    ClickedCloseWork: () =>
      setWork(model, (work) =>
        UiStruct.evolve(work, {
          isOpen: () => false,
          armedStop: () => Option.none(),
        })
      ),
    ClickedPreviousChildren: () =>
      setWork(model, (work) =>
        UiStruct.evolve(disarmStop(work), { isPreviousOpen: (open) => !open })
      ),
    ClickedMoreChildren: ({ group }) =>
      group === "active"
        ? setWork(model, (work) =>
            UiStruct.evolve(disarmStop(work), {
              shownActive: (shown) => shown + LINEAGE_PAGE,
            })
          )
        : setWork(model, (work) =>
            UiStruct.evolve(disarmStop(work), {
              shownPrevious: (shown) => shown + LINEAGE_PAGE,
            })
          ),
    ClickedStopChild: ({ threadId }) => {
      if (model.work.stopping.includes(threadId)) {
        return { model };
      }

      // Nothing undoes a stop: the first press asks "Stop?" in place, the second stops (U-3).
      if (!Option.contains(model.work.armedStop, threadId)) {
        return armStop(model, threadId);
      }

      return {
        model: UiStruct.evolve(model, {
          work: (work) =>
            UiStruct.evolve(work, {
              armedStop: () => Option.none(),
              stopping: (stopping) => [...stopping, threadId],
              failure: () => Option.none(),
            }),
        }),
        commands: [StopChild.make({ threadId })],
      };
    },
    BlurredStop: () =>
      Option.isNone(model.work.armedStop)
        ? { model }
        : setWork(model, disarmStop),
    LapsedStop: ({ key }) =>
      Option.contains(model.work.armedStop, key)
        ? setWork(model, disarmStop)
        : { model },
    // The stop's answer comes after the run's abort joined, so the row now says what is true: a
    // child the stop could not bring to rest (held, or one whose queued input started a run) shows
    // its own state again rather than Stopping for ever.
    StoppedChild: ({ threadId }) =>
      setWork(model, (work) =>
        UiStruct.evolve(work, {
          stopping: (stopping) => stopping.filter((id) => id !== threadId),
        })
      ),
    FailedStopChild: ({ threadId, message: text }) =>
      setWork(model, (work) =>
        UiStruct.evolve(work, {
          stopping: (stopping) => stopping.filter((id) => id !== threadId),
          failure: () => Option.some(text),
        })
      ),
    ClickedStopWorkflow: ({ threadId, workflowId, nodeId }) => {
      const key = stopKeyOf(workflowId, nodeId);

      if (model.work.stoppingWork.includes(key)) {
        return { model };
      }

      // A node's row Stop asks "Stop?" first, as a child's does; the worded "Stop workflow" does not.
      if (
        Option.isSome(nodeId) &&
        !Option.contains(model.work.armedStop, key)
      ) {
        return armStop(model, key);
      }

      return {
        model: UiStruct.evolve(model, {
          work: (work) =>
            UiStruct.evolve(work, {
              armedStop: () => Option.none(),
              stoppingWork: (stopping) => [...stopping, key],
              failure: () => Option.none(),
            }),
        }),
        commands: [StopWorkflow.make({ key, threadId, workflowId, nodeId })],
      };
    },
    // The stop answers once it is marked, so the ledger the panel reads already says how it ended.
    StoppedWorkflow: ({ key }) =>
      setWork(model, (work) =>
        UiStruct.evolve(work, {
          stoppingWork: (stopping) => stopping.filter((found) => found !== key),
        })
      ),
    FailedStopWorkflow: ({ key, message: text }) =>
      setWork(model, (work) =>
        UiStruct.evolve(work, {
          stoppingWork: (stopping) => stopping.filter((found) => found !== key),
          failure: () => Option.some(text),
        })
      ),
    ClickedDismissWorkFailure: () =>
      setWork(model, (work) =>
        UiStruct.evolve(disarmStop(work), { failure: () => Option.none() })
      ),

    ClickedRestingThreads: () =>
      setManagedList(model, (list) =>
        UiStruct.evolve(list, { isRestingOpen: (open) => !open })
      ),
    ClickedMoreManaged: ({ group }) =>
      setManagedList(model, (list) =>
        group === "live"
          ? UiStruct.evolve(list, {
              shownLive: (shown) => shown + LINEAGE_PAGE,
            })
          : UiStruct.evolve(list, {
              shownResting: (shown) => shown + LINEAGE_PAGE,
            })
      ),

    ClickedPreviousThreads: () => openPrevious(model),
    ClickedMorePreviousThreads: () => morePrevious(model),
    ReceivedPreviousThreads: ({ more, page, request }) =>
      request === model.previous.request
        ? setPrevious(model, (previous) =>
            UiStruct.evolve(previous, {
              isLoading: () => false,
              failure: () => Option.none(),
              rows: (rows) =>
                Option.some({
                  threads: more
                    ? [
                        ...Option.match(rows, {
                          onNone: () => [],
                          onSome: (shown) => shown.threads,
                        }),
                        ...page.threads,
                      ]
                    : page.threads,
                  next: page.next,
                }),
            })
          )
        : { model },
    FailedPreviousThreads: ({ message: text, request }) =>
      request === model.previous.request
        ? setPrevious(model, (previous) =>
            UiStruct.evolve(previous, {
              isLoading: () => false,
              failure: () => Option.some(text),
            })
          )
        : { model },
    ClickedPreviousThread: ({ thread }) => openEarlierThread(model, thread),
    // Its project becomes the selected one, so the fold reads that project's rows.
    LookedUpEarlierThread: ({ thread, threadId }) =>
      Option.isSome(thread) && thread.value.id === threadId
        ? syncPrevious(
            UiStruct.evolve(model, {
              previous: (previous) =>
                UiStruct.evolve(previous, { opened: () => thread }),
            }),
            model.context
          )
        : { model },
    ClickedOpenProjectThread: ({ projectId }) => openProject(model, projectId),

    ClickedMenu: ({ target }) => ({
      model: UiStruct.evolve(model, {
        menu: (open) =>
          Option.exists(
            open,
            (current) => menuKeyOf(current) === menuKeyOf(target)
          )
            ? Option.none()
            : Option.some(target),
      }),
    }),
    ClickedCloseMenu: () => ({
      model: UiStruct.evolve(model, { menu: () => Option.none() }),
    }),
    ClickedManage: ({ action }) => ({
      model: UiStruct.evolve(model, {
        menu: () => Option.none(),
        isSheetOpen: () => false,
        manage: () =>
          Option.some({
            action,
            text: currentNameOf(model, action),
            isSending: false,
            failure: Option.none(),
          }),
      }),
    }),
    ChangedManageText: ({ value }) =>
      setManage(model, (manage) => ({
        ...manage,
        text: value,
        failure: Option.none(),
      })),
    ClickedConfirmManage: () => confirmManage(model),
    ClickedCancelManage: () => ({
      model: UiStruct.evolve(model, { manage: () => Option.none() }),
    }),
    CompletedManage: ({ action }) => completeManage(model, action),
    FailedManage: ({ message: text }) =>
      setManage(model, (manage) => ({
        ...manage,
        isSending: false,
        failure: Option.some(text),
      })),

    ClickedGoal: () => ({
      model: UiStruct.evolve(model, {
        goal: (goal) => UiStruct.evolve(goal, { isOpen: (open) => !open }),
        work: (work) =>
          model.goal.isOpen
            ? disarmStop(work)
            : UiStruct.evolve(disarmStop(work), { isOpen: () => false }),
      }),
    }),
    ClickedCloseGoal: () =>
      setGoal(model, (goal) => UiStruct.evolve(goal, { isOpen: () => false })),
    // One mark per criterion at a time; the goal document, not the answer, says where it stands.
    ClickedMarkCriterion: ({ threadId, criterionId, ok }) =>
      model.goal.marking.includes(criterionId)
        ? { model }
        : {
            model: UiStruct.evolve(model, {
              goal: (goal) =>
                UiStruct.evolve(goal, {
                  marking: (marking) => [...marking, criterionId],
                  failure: () => Option.none(),
                }),
            }),
            commands: [MarkCriterion.make({ threadId, criterionId, ok })],
          },
    MarkedCriterion: ({ criterionId }) =>
      setGoal(model, (goal) =>
        UiStruct.evolve(goal, {
          marking: (marking) => marking.filter((id) => id !== criterionId),
        })
      ),
    FailedMarkCriterion: ({ criterionId, message: text }) =>
      setGoal(model, (goal) =>
        UiStruct.evolve(goal, {
          marking: (marking) => marking.filter((id) => id !== criterionId),
          failure: () => Option.some(text),
        })
      ),
    ClickedDismissGoalFailure: () =>
      setGoal(model, (goal) =>
        UiStruct.evolve(goal, { failure: () => Option.none() })
      ),
  });

/**
 * The shell's update. A change to the scratch thread this page holds moves the favicon's number,
 * which counts it.
 */
export const update = (model: Model, message: Message): UpdateReturn => {
  const stepped = step(model, message);

  if (Equal.equals(stepped.model.scratch.threadId, model.scratch.threadId)) {
    return stepped;
  }

  const synced = withVisits(stepped.model, stepped.commands);

  return { ...stepped, model: synced.model, commands: synced.commands ?? [] };
};

/** One request the root made of the shell, applied. */
const applyRequest = (model: Model, request: ShellRequest): InformReturn =>
  ShellRequest.match(request, {
    OpenAddProject: () => openAddProject(model),
    FollowDraftProject: ({ projectId }) => followDraftProject(projectId)(model),
    AdoptScratchThread: ({ threadId }) => adoptScratchThread(threadId)(model),
    ForgetScratchLaunch: ({ threadId }) => forgetScratchLaunch(threadId)(model),
  });

/** The requests the shell has not applied yet, in order, each once (`requestSeq`). */
export const applyRequests = (
  model: Model,
  requests: ReadonlyArray<QueuedShellRequest>
): InformReturn => {
  const start: InformReturn = { model };

  return Array.reduce(
    requests.filter((queued) => queued.seq > model.requestSeq),
    start,
    (done, queued) => {
      const next = applyRequest(
        UiStruct.evolve(done.model, { requestSeq: queued.seq }),
        queued.request
      );

      return {
        model: next.model,
        commands: Array.appendAll(done.commands ?? [], next.commands ?? []),
      };
    }
  );
};

/** Whether `a` and `b` tell the shell the same: the same snapshot, route and flags. */
export const sameContext = (a: ShellContext, b: ShellContext): boolean =>
  Option.getOrNull(a.shell) === Option.getOrNull(b.shell) &&
  Equal.equals(a.route, b.route) &&
  a.hasClient === b.hasClient &&
  a.isLive === b.isLive &&
  Option.getOrNull(a.defaults) === Option.getOrNull(b.defaults) &&
  Equal.equals(a.draftProjectId, b.draftProjectId);

/**
 * The shell caught up with its props: the context told when it moved, then the root's requests the
 * shell has not applied. Every step runs after it, so a message never sees a stale context.
 */
export const catchUp = (
  model: Model,
  context: ShellContext,
  requests: ReadonlyArray<QueuedShellRequest>
): InformReturn => {
  const told =
    model.started && sameContext(model.context, context)
      ? { model }
      : inform(model, context);

  const asked = applyRequests(told.model, requests);

  return {
    model: asked.model,
    commands: Array.appendAll(told.commands ?? [], asked.commands ?? []),
  };
};

/** What the root hears when the scratch overlay showed, hid or changed thread. */
export const scratchEventOf = (
  before: Model,
  after: Model
): ReadonlyArray<Events> =>
  before.scratch.isOpen === after.scratch.isOpen &&
  Equal.equals(before.scratch.threadId, after.scratch.threadId)
    ? []
    : [
        Events.ChangedScratch({
          isOpen: after.scratch.isOpen,
          threadId: after.scratch.threadId,
        }),
      ];
