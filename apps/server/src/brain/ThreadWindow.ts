import type { ConversationView, Op } from "@cairn/protocol/Thread";
import type {
  EntryRecord,
  ConversationView as PiConversationView,
} from "@earendil-works/pi-durable";
import { Data, Result } from "effect";

import {
  decodeProjectedView,
  diffProjected,
  entryWireBytes,
  projectViewJson,
} from "./ThreadWire.ts";
import type { JsonRecord, ThreadWireError } from "./ThreadWire.ts";

export interface WindowPolicy {
  readonly maxUserTurns: number;
  readonly maxEntries: number;
  readonly maxBytes: number;
}

export const WINDOW_POLICY: WindowPolicy = {
  maxUserTurns: 10,
  maxEntries: 75,
  maxBytes: 1_048_576,
};

const USER_KINDS: ReadonlySet<string> = new Set(["pi.user", "cairn.user"]);

const isUserEntry = (entry: EntryRecord) => USER_KINDS.has(entry.kind);

export const windowStart = (
  entries: ReadonlyArray<EntryRecord>,
  policy: WindowPolicy = WINDOW_POLICY
): number => {
  let start = entries.length;
  let bytes = 0;
  let userTurns = 0;

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];

    if (entry === undefined) {
      break;
    }

    const size = entryWireBytes(entry);
    const held = entries.length - start;

    if (
      held > 0 &&
      (userTurns >= policy.maxUserTurns ||
        held >= policy.maxEntries ||
        bytes + size > policy.maxBytes)
    ) {
      break;
    }

    start = index;
    bytes += size;

    if (isUserEntry(entry)) {
      userTurns += 1;
    }
  }

  const first = entries[start];

  if (first === undefined || isUserEntry(first)) {
    return start;
  }

  const half = start + Math.floor((entries.length - start) / 2);

  for (let index = start + 1; index <= half; index += 1) {
    const entry = entries[index];

    if (entry !== undefined && isUserEntry(entry)) {
      return index;
    }
  }

  return start;
};

export interface WindowedView {
  readonly view: ConversationView;
  readonly entriesOffset: number;
}

export type WindowFrame = Data.TaggedEnum<{
  Ops: { readonly ops: ReadonlyArray<Op> };
  Snapshot: WindowedView;
}>;

export const WindowFrame = Data.taggedEnum<WindowFrame>();

export interface WindowedProjector {
  snapshot(
    view: PiConversationView
  ): Result.Result<WindowedView, ThreadWireError>;
  advance(
    view: PiConversationView
  ): Result.Result<WindowFrame, ThreadWireError>;
}

const keepsPrefix = (
  entries: ReadonlyArray<EntryRecord>,
  prefix: ReadonlyArray<EntryRecord["id"]>
) =>
  entries.length >= prefix.length &&
  prefix.every((id, index) => entries[index]?.id === id);

export const windowedProjector = (
  policy: WindowPolicy = WINDOW_POLICY
): WindowedProjector => {
  let previous: JsonRecord = {};
  let prefix: ReadonlyArray<EntryRecord["id"]> = [];

  const open = (
    view: PiConversationView
  ): Result.Result<WindowedView, ThreadWireError> => {
    const offset = windowStart(view.entries, policy);

    previous = projectViewJson(view, offset);
    prefix = view.entries.slice(0, offset).map((entry) => entry.id);

    return Result.map(decodeProjectedView(previous), (projected) => ({
      view: projected,
      entriesOffset: offset,
    }));
  };

  return {
    snapshot: open,
    advance: (view) => {
      if (!keepsPrefix(view.entries, prefix)) {
        return Result.map(open(view), WindowFrame.Snapshot);
      }

      const next = projectViewJson(view, prefix.length);
      const ops = diffProjected(previous, next);

      previous = next;

      return Result.map(ops, (found) => WindowFrame.Ops({ ops: found }));
    },
  };
};
