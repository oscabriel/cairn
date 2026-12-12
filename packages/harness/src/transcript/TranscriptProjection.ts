import { NonNegativeInt } from "@cairn/domain/Types";
import { isJsonValue } from "@earendil-works/chord/json";
import type { JsonValue } from "@earendil-works/chord/json";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { Array as Arr, Option, Predicate, Schema } from "effect";

export const USER_ENTRY_KIND = "cairn.user";

export const NOTICE_ENTRY_KIND = "cairn.notice";

export const NOTE_ENTRY_KIND = "cairn.note";

export const COMPACTION_FAILURE_ENTRY_KIND = "cairn.compaction-failure";

export const BRAIN_INPUT_ENTRY_KIND = "pi.user";

export const CLAUDE_STAMP = "cairn.claude";

export const HIDDEN_ENTRY_KINDS: ReadonlySet<string> = new Set([
  "pi.system",
  "cairn.hidden",
  CLAUDE_STAMP,
]);

export const TRANSCRIPT_STRING_LIMIT_BYTES = 64 * 1024;

export const TRUNCATION_MARKER = " [cut]";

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

export const TranscriptRole = Schema.Literals([
  "user",
  "brain_input",
  "notice",
  "note",
  "assistant",
  "tool_result",
  "compaction",
  "reset",
  "other",
]);

export type TranscriptRole = typeof TranscriptRole.Type;

export const ImageRef = Schema.TaggedStruct("ImageRef", {
  entryId: NonNegativeInt,
  index: NonNegativeInt,
  mimeType: Schema.String,
  bytes: NonNegativeInt,
});

export type ImageRef = typeof ImageRef.Type;

export const TranscriptItem = Schema.Struct({
  offset: NonNegativeInt,
  entryId: NonNegativeInt,
  kind: Schema.String,
  role: TranscriptRole,
  from: Schema.NullOr(Schema.String),
  content: Schema.Json,
  data: Schema.Json,
  truncated: Schema.Boolean,
});

export type TranscriptItem = typeof TranscriptItem.Type;

export const TranscriptWindow = Schema.Struct({
  entriesOffset: NonNegativeInt,
  activeEntries: NonNegativeInt,
  items: Schema.Array(TranscriptItem),
});

export type TranscriptWindow = typeof TranscriptWindow.Type;

const ROLES: Readonly<Record<string, TranscriptRole>> = {
  [USER_ENTRY_KIND]: "user",
  [BRAIN_INPUT_ENTRY_KIND]: "brain_input",
  [NOTICE_ENTRY_KIND]: "notice",
  [NOTE_ENTRY_KIND]: "note",
  "pi.assistant": "assistant",
  "pi.tool-result": "tool_result",
  "pi.compaction": "compaction",
  [COMPACTION_FAILURE_ENTRY_KIND]: "compaction",
  "pi.reset": "reset",
};

export const roleOf = (kind: string): TranscriptRole => ROLES[kind] ?? "other";

export const isTurnEntry = (entry: EntryRecord): boolean =>
  entry.kind === USER_ENTRY_KIND || entry.kind === BRAIN_INPUT_ENTRY_KIND;

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const MARKER_BYTES = encoder.encode(TRUNCATION_MARKER).length;

const cutString = (text: string): Option.Option<string> => {
  if (text.length * 3 <= TRANSCRIPT_STRING_LIMIT_BYTES) {
    return Option.none();
  }

  const bytes = encoder.encode(text);

  if (bytes.length <= TRANSCRIPT_STRING_LIMIT_BYTES) {
    return Option.none();
  }

  const kept = decoder
    .decode(bytes.subarray(0, TRANSCRIPT_STRING_LIMIT_BYTES - MARKER_BYTES))
    .replace(/�$/u, "");

  return Option.some(`${kept}${TRUNCATION_MARKER}`);
};

const base64Bytes = (data: string): number => {
  const padding = (data.endsWith("=") ? 1 : 0) + (data.endsWith("==") ? 1 : 0);

  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
};

interface Walk {
  readonly entryId: number;
  images: number;
  truncated: boolean;
}

interface JsonRecord {
  readonly [key: string]: Schema.Json;
}

const isRecord = (value: Schema.Json): value is JsonRecord =>
  Predicate.isObject(value) && !Arr.isArray(value);

const isJsonArray = (value: Schema.Json): value is ReadonlyArray<Schema.Json> =>
  Arr.isArray(value);

const isStamp = (value: Schema.Json): boolean =>
  isRecord(value) && value.type === CLAUDE_STAMP;

const projectValue = (value: Schema.Json, walk: Walk): Schema.Json => {
  if (isJsonArray(value)) {
    return value
      .filter((item) => !isStamp(item))
      .map((item) => projectValue(item, walk));
  }

  if (Predicate.isString(value)) {
    return Option.match(cutString(value), {
      onNone: () => value,
      onSome: (cut) => {
        walk.truncated = true;

        return cut;
      },
    });
  }

  if (!isRecord(value)) {
    return value;
  }

  const { data, mimeType, type } = value;

  if (type === "image" && Predicate.isString(data)) {
    const index = walk.images;

    walk.images += 1;

    return ImageRef.make({
      entryId: walk.entryId,
      index,
      mimeType: Predicate.isString(mimeType)
        ? mimeType
        : "application/octet-stream",
      bytes: base64Bytes(data),
    });
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== CLAUDE_STAMP)
      .map(([key, field]) => [key, projectValue(field, walk)])
  );
};

const jsonOf = (value: JsonValue | undefined): Schema.Json => value ?? null;

export interface EntryImage {
  readonly mimeType: string;
  readonly data: string;
}

const collectImages = (value: Schema.Json, found: Array<EntryImage>): void => {
  if (isJsonArray(value)) {
    for (const item of value) {
      if (!isStamp(item)) {
        collectImages(item, found);
      }
    }

    return;
  }

  if (!isRecord(value)) {
    return;
  }

  const { data, mimeType, type } = value;

  if (type === "image" && Predicate.isString(data)) {
    found.push({
      mimeType: Predicate.isString(mimeType)
        ? mimeType
        : "application/octet-stream",
      data,
    });

    return;
  }

  for (const [key, field] of Object.entries(value)) {
    if (key !== CLAUDE_STAMP) {
      collectImages(field, found);
    }
  }
};

export const imagesOf = (entry: EntryRecord): ReadonlyArray<EntryImage> => {
  if (HIDDEN_ENTRY_KINDS.has(entry.kind)) {
    return [];
  }

  const found: Array<EntryImage> = [];

  collectImages(
    (entry.model ?? []).map((message) =>
      isJsonValue(message) ? message : null
    ),
    found
  );
  collectImages(jsonOf(entry.data), found);

  return found;
};

export const imageAt = (
  entries: ReadonlyArray<EntryRecord>,
  entryId: number,
  index: number
): Option.Option<EntryImage> =>
  Option.flatMap(
    Arr.findFirst(entries, (entry) => entry.id === entryId),
    (entry) => Arr.get(imagesOf(entry), index)
  );

const fromOf = (data: Schema.Json): string | null =>
  isRecord(data) && Predicate.isString(data.from) ? data.from : null;

export const projectEntry = (
  entry: EntryRecord,
  offset: number
): Option.Option<TranscriptItem> => {
  if (HIDDEN_ENTRY_KINDS.has(entry.kind)) {
    return Option.none();
  }

  const walk: Walk = { entryId: entry.id, images: 0, truncated: false };
  const content = projectValue(
    (entry.model ?? []).map((message) =>
      isJsonValue(message) ? message : null
    ),
    walk
  );
  const data = projectValue(jsonOf(entry.data), walk);

  return Option.some({
    offset,
    entryId: entry.id,
    kind: entry.kind,
    role: roleOf(entry.kind),
    from: entry.kind === USER_ENTRY_KIND ? fromOf(data) : null,
    content,
    data,
    truncated: walk.truncated,
  });
};

export const itemBytes = (item: TranscriptItem): number =>
  encoder.encode(JSON.stringify(item)).length;

const projectAll = (
  entries: ReadonlyArray<EntryRecord>,
  start: number,
  end: number
): ReadonlyArray<TranscriptItem> =>
  entries
    .slice(start, end)
    .flatMap((entry, index) =>
      Option.toArray(projectEntry(entry, start + index))
    );

export const windowStart = (
  entries: ReadonlyArray<EntryRecord>,
  policy: WindowPolicy = WINDOW_POLICY
): number => {
  let start = entries.length;
  let bytes = 0;
  let turns = 0;

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];

    if (entry === undefined) {
      break;
    }

    const size = Option.match(projectEntry(entry, index), {
      onNone: () => 0,
      onSome: itemBytes,
    });
    const held = entries.length - start;
    const turn = isTurnEntry(entry);

    if (
      held > 0 &&
      (turns >= policy.maxUserTurns ||
        held >= policy.maxEntries ||
        bytes + size > policy.maxBytes)
    ) {
      break;
    }

    start = index;
    bytes += size;

    if (turn) {
      turns += 1;
    }
  }

  return start;
};

export const windowOf = (
  entries: ReadonlyArray<EntryRecord>,
  policy: WindowPolicy = WINDOW_POLICY
): TranscriptWindow => {
  const start = windowStart(entries, policy);

  return {
    entriesOffset: start,
    activeEntries: entries.length,
    items: projectAll(entries, start, entries.length),
  };
};

export const HISTORY_MAX_LIMIT = 500;

const wholeOr = (value: number, fallback: number): number =>
  Number.isFinite(value) ? Math.trunc(value) : fallback;

export const historyOf = (
  entries: ReadonlyArray<EntryRecord>,
  beforeOffset: number,
  limit: number,
  through: Option.Option<number> = Option.none()
): TranscriptWindow => {
  const end = Math.max(
    0,
    Math.min(wholeOr(beforeOffset, entries.length), entries.length)
  );
  const size = Math.min(HISTORY_MAX_LIMIT, Math.max(1, wholeOr(limit, 1)));
  const start = Math.max(
    0,
    Option.match(through, {
      onNone: () => end - size,
      onSome: (offset) => Math.min(end - size, wholeOr(offset, end - size)),
    })
  );

  return {
    entriesOffset: start,
    activeEntries: entries.length,
    items: projectAll(entries, start, end),
  };
};
