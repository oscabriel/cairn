import type { ThreadId } from "@cairn/domain/Ids";
import type { SidebarFacts } from "@cairn/domain/views/ShellSidebarView";
import { Option, Schema } from "effect";

export const AppCommandName = Schema.Literals([
  "model",
  "find",
  "stop",
  "refresh",
]);

export type AppCommandName = typeof AppCommandName.Type;

export const ThreadViewCommand = Schema.Literals(["find", "refresh"]);

export type ThreadViewCommand = typeof ThreadViewCommand.Type;

export interface AppCommand {
  readonly name: AppCommandName;
  readonly description: string;
}

export interface AppCommandStanding {
  readonly inThread: boolean;
  readonly picksModel: boolean;
  readonly working: boolean;
  readonly refreshable: boolean;
}

const command = (name: AppCommandName, description: string): AppCommand => ({
  name,
  description,
});

export const appCommandLabel = (listed: AppCommand): string =>
  `/${listed.name}`;

export const appCommandsOf = (
  standing: AppCommandStanding
): ReadonlyArray<AppCommand> => [
  ...(standing.picksModel
    ? [
        command(
          "model",
          standing.inThread
            ? "Choose the model for this thread"
            : "Choose the model for the new thread"
        ),
      ]
    : []),
  ...(standing.inThread ? [command("find", "Find text in this thread")] : []),
  ...(standing.working ? [command("stop", "Stop the running turn")] : []),
  ...(standing.refreshable
    ? [command("refresh", "Replace this thread with a fresh one")]
    : []),
];

export const isRefreshableIn = (
  sidebar: Option.Option<SidebarFacts>,
  threadId: ThreadId
): boolean =>
  Option.exists(sidebar, (facts) =>
    facts.threads.some(
      (thread) =>
        thread.threadId === threadId &&
        Option.isNone(thread.lineage) &&
        facts.projects.some(
          (project) =>
            project.projectId === thread.projectId && !project.isScratch
        )
    )
  );

export const threadViewCommandOf = (
  name: AppCommandName
): Option.Option<ThreadViewCommand> =>
  name === "find" || name === "refresh" ? Option.some(name) : Option.none();
