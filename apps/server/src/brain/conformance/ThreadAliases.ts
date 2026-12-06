import type { ThreadId } from "@cairn/protocol/Ids";
import { Option, Predicate } from "effect";
import type { Schema } from "effect";

import type { HarnessEvent } from "../HarnessSeam.ts";

type Json = Schema.Json;

export const isJsonRecord = (value: Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const ALIAS_TOKEN = /\$(?<alias>parent|child\d+)/gu;

const isJsonList = (value: Json): value is Schema.JsonArray =>
  Array.isArray(value);

export const PARENT_ALIAS = "parent";

export interface ThreadAliases {
  aliasOf(threadId: ThreadId): Option.Option<string>;
  idOf(alias: string): Option.Option<ThreadId>;
  readonly threads: () => ReadonlyArray<ThreadId>;
  learn(event: HarnessEvent): Option.Option<ThreadId>;
}

export const threadAliasesOf = (parent: ThreadId): ThreadAliases => {
  const byAlias = new Map<string, ThreadId>([[PARENT_ALIAS, parent]]);
  const byThread = new Map<ThreadId, string>([[parent, PARENT_ALIAS]]);

  const add = (child: ThreadId): Option.Option<ThreadId> => {
    if (byThread.has(child)) {
      return Option.none();
    }

    const alias = `child${byThread.size}`;

    byAlias.set(alias, child);
    byThread.set(child, alias);

    return Option.some(child);
  };

  return {
    aliasOf: (threadId) => Option.fromUndefinedOr(byThread.get(threadId)),
    idOf: (alias) => Option.fromUndefinedOr(byAlias.get(alias)),
    threads: () => [...byThread.keys()],
    learn: (event) => {
      if (Predicate.isTagged(event, "ThreadEnsured")) {
        return Option.isSome(event.parent)
          ? add(event.threadId)
          : Option.none();
      }

      return Predicate.isTagged(event, "SubagentUpdated")
        ? add(event.child)
        : Option.none();
    },
  };
};

export const resolveAliases = (value: Json, aliases: ThreadAliases): Json => {
  if (Predicate.isString(value)) {
    return value.replaceAll(ALIAS_TOKEN, (token, alias: string) =>
      Option.getOrElse(aliases.idOf(alias), () => token)
    );
  }

  if (isJsonList(value)) {
    return value.map((item) => resolveAliases(item, aliases));
  }

  if (isJsonRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        resolveAliases(item, aliases),
      ])
    );
  }

  return value;
};

export const maskThreadIds = (value: Json, aliases: ThreadAliases): Json => {
  if (Predicate.isString(value)) {
    let text = value;

    for (const threadId of aliases.threads()) {
      for (const alias of Option.toArray(aliases.aliasOf(threadId))) {
        text = text.replaceAll(threadId, `$${alias}`);
      }
    }

    return text;
  }

  if (isJsonList(value)) {
    return value.map((item) => maskThreadIds(item, aliases));
  }

  if (isJsonRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        maskThreadIds(item, aliases),
      ])
    );
  }

  return value;
};
