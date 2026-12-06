import type {
  ProjectShell,
  ShellSnapshot,
  ThreadShell,
} from "@cairn/protocol/Shell";
import { Array, Option } from "effect";

export const threadRowOf = (
  shell: Option.Option<ShellSnapshot>,
  threadId: string
): Option.Option<ThreadShell> =>
  Option.flatMap(shell, (snapshot) =>
    Array.findFirst(snapshot.threads, (thread) => thread.id === threadId)
  );

export const projectOf = (
  shell: Option.Option<ShellSnapshot>,
  thread: ThreadShell
): Option.Option<ProjectShell> =>
  Option.flatMap(shell, (snapshot) =>
    Array.findFirst(
      snapshot.projects,
      (project) => project.id === thread.projectId
    )
  );
