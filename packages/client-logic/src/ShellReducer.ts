import type {
  ShellDelta,
  ShellSnapshot,
  ShellStreamItem,
} from "@cairn/protocol/Shell";
import { ProjectShell, ThreadShell } from "@cairn/protocol/Shell";
import { Match, Option, Schema } from "effect";

const sameThreadShell = Schema.toEquivalence(ThreadShell);

const sameProjectShell = Schema.toEquivalence(ProjectShell);

const upsertById = <T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  item: T,
  same: (left: T, right: T) => boolean
): ReadonlyArray<T> => {
  const index = items.findIndex((candidate) => candidate.id === item.id);

  if (index === -1) {
    return [...items, item];
  }

  const existing = items[index];

  if (existing !== undefined && same(existing, item)) {
    return items;
  }

  return items.map((candidate, candidateIndex) =>
    candidateIndex === index ? item : candidate
  );
};

export const reuseUnchangedThreadShells = (
  previous: Option.Option<ShellSnapshot>,
  next: ShellSnapshot
): ShellSnapshot => {
  if (Option.isNone(previous) || previous.value.threads.length === 0) {
    return next;
  }

  const previousById = new Map(
    previous.value.threads.map((thread) => [thread.id, thread] as const)
  );

  let changed = false;

  const threads = next.threads.map((thread) => {
    const prior = previousById.get(thread.id);

    if (prior === undefined || !sameThreadShell(prior, thread)) {
      return thread;
    }

    changed = true;

    return prior;
  });

  return changed ? { ...next, threads } : next;
};

export const applyShellStreamEvent = (
  snapshot: ShellSnapshot,
  event: ShellDelta
): ShellSnapshot => {
  if (event.sequence <= snapshot.snapshotSequence) {
    return snapshot;
  }

  return Match.valueTags(event, {
    ProjectUpdated: ({ project, sequence }) => ({
      ...snapshot,
      projects: upsertById(snapshot.projects, project, sameProjectShell),
      snapshotSequence: sequence,
    }),
    ProjectRemoved: ({ projectId, sequence }) => ({
      ...snapshot,
      projects: snapshot.projects.filter((project) => project.id !== projectId),
      snapshotSequence: sequence,
    }),
    ThreadUpdated: ({ sequence, thread }) => ({
      ...snapshot,
      threads: upsertById(snapshot.threads, thread, sameThreadShell),
      snapshotSequence: sequence,
    }),
    ThreadRemoved: ({ sequence, threadId }) => ({
      ...snapshot,
      threads: snapshot.threads.filter((thread) => thread.id !== threadId),
      snapshotSequence: sequence,
    }),
  });
};

export const applyShellStreamItem = (
  state: Option.Option<ShellSnapshot>,
  item: ShellStreamItem
): Option.Option<ShellSnapshot> =>
  Match.valueTags(item, {
    Snapshot: ({ snapshot }) =>
      Option.some(reuseUnchangedThreadShells(state, snapshot)),
    Synchronized: () => state,
    ProjectUpdated: (event) =>
      Option.map(state, (snapshot) => applyShellStreamEvent(snapshot, event)),
    ProjectRemoved: (event) =>
      Option.map(state, (snapshot) => applyShellStreamEvent(snapshot, event)),
    ThreadUpdated: (event) =>
      Option.map(state, (snapshot) => applyShellStreamEvent(snapshot, event)),
    ThreadRemoved: (event) =>
      Option.map(state, (snapshot) => applyShellStreamEvent(snapshot, event)),
  });

export const shellCursor = (
  state: Option.Option<ShellSnapshot>
): Option.Option<number> =>
  Option.map(state, (snapshot) => snapshot.snapshotSequence);
