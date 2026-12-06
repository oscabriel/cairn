import type { Locator } from "effect/ui/testing";

export const HOOK_ATTRIBUTES = [
  "data-testid",
  "data-menu-id",
  "data-slot",
  "data-sidebar-state",
  "data-ui",
  "data-timeline-row-kind",
  "data-message-role",
  "data-thread-item",
  "data-trigger",
  "data-level",
  "data-soft-keyboard",
  "data-resting-block",
  "data-resting-controls-overflow",
] as const;

export const HOOK_PREFIXES = [
  "data-chat-",
  "data-composer-",
  "data-changed-files-",
] as const;

const NAMED: ReadonlySet<string> = new Set(HOOK_ATTRIBUTES);

export const isHook = (name: string): boolean =>
  NAMED.has(name) || HOOK_PREFIXES.some((prefix) => name.startsWith(prefix));

const KEYED_BY_VALUE: ReadonlySet<string> = new Set([
  "data-testid",
  "data-menu-id",
  "data-slot",
  "data-timeline-row-kind",
  "data-message-role",
  "data-trigger",
]);

const keyOf = (name: string, value: string): string =>
  KEYED_BY_VALUE.has(name) ? `${name}=${value}` : name;

export const hooksOf = (root: Locator.Node): ReadonlyArray<string> => {
  const found = new Set<string>();
  const pending: Array<Locator.Node> = [root];

  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    for (const [name, value] of Object.entries(node.attrs ?? {})) {
      if (value !== undefined && isHook(name)) {
        found.add(keyOf(name, value));
      }
    }

    for (const child of node.children ?? []) {
      pending.push(child);
    }
  }

  return [...found].toSorted();
};
