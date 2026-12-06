import {
  ConversationView,
  Entry,
  Op,
  TRUNCATION_MARKER,
  VISIBLE_DOCUMENTS,
  WIRE_STRING_LIMIT_BYTES,
} from "@cairn/protocol/Thread";
import { diffRevisions } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import { isJsonValue } from "@earendil-works/chord/json";
import type {
  EntryRecord,
  ConversationView as PiConversationView,
} from "@earendil-works/pi-durable";
import { Option, Predicate, Result, Schema } from "effect";

export const HIDDEN_ENTRY_KIND = "cairn.hidden";

const HIDDEN_KINDS: ReadonlySet<string> = new Set(["pi.system"]);

const HIDDEN_DIAGNOSTIC = "cairn.claude";

const VISIBLE: ReadonlySet<string> = new Set(VISIBLE_DOCUMENTS);

export interface JsonRecord {
  [key: string]: JsonValue;
}

export class ThreadWireError extends Schema.TaggedError<ThreadWireError>()(
  "ThreadWireError",
  {
    message: Schema.String,
  }
) {}

export type ProjectionMode = "stream" | "full";

const AttachmentImageRef = Schema.TaggedStruct("Attachment", {
  attachmentId: Schema.String,
});

const EntryImageRef = Schema.TaggedStruct("EntryImage", {
  entryId: Schema.Finite,
  index: Schema.Finite,
});

interface Walk {
  readonly mode: ProjectionMode;
  readonly imageRef: (index: number) => Option.Option<JsonRecord>;
  images: number;
}

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const MARKER_BYTES = encoder.encode(TRUNCATION_MARKER).length;

const cut = (text: string): Option.Option<string> => {
  if (text.length * 3 <= WIRE_STRING_LIMIT_BYTES) {
    return Option.none();
  }

  const bytes = encoder.encode(text);

  if (bytes.length <= WIRE_STRING_LIMIT_BYTES) {
    return Option.none();
  }

  const kept = decoder
    .decode(bytes.subarray(0, WIRE_STRING_LIMIT_BYTES - MARKER_BYTES))
    .replace(/�$/u, "");

  return Option.some(`${kept}${TRUNCATION_MARKER}`);
};

const isRecord = (value: JsonValue): value is JsonRecord =>
  Predicate.isObject(value) && !Array.isArray(value);

const base64Bytes = (data: string) => {
  let padding = 0;

  if (data.endsWith("==")) {
    padding = 2;
  } else if (data.endsWith("=")) {
    padding = 1;
  }

  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
};

const projectImage = (value: JsonRecord, data: string, walk: Walk) => {
  const index = walk.images;

  walk.images += 1;

  const { mimeType } = value;

  const image: JsonRecord = {
    type: "image",
    mimeType: Predicate.isString(mimeType)
      ? mimeType
      : "application/octet-stream",
    bytes: base64Bytes(data),
  };

  const ref = walk.imageRef(index);

  if (Option.isSome(ref)) {
    image.ref = ref.value;
  }

  return image;
};

const isStamp = (item: JsonValue) =>
  isRecord(item) && item.type === HIDDEN_DIAGNOSTIC;

const projectValue = (value: JsonValue, walk: Walk): JsonValue => {
  if (Array.isArray(value)) {
    let changed = false;

    const next = value.map((item) => {
      const projected = projectValue(item, walk);

      changed ||= projected !== item;

      return projected;
    });

    return changed ? next : value;
  }

  if (!isRecord(value)) {
    return value;
  }

  const { data, type } = value;

  if (type === "image" && Predicate.isString(data)) {
    return projectImage(value, data, walk);
  }

  let changed = false;
  let truncated = false;
  const next: JsonRecord = {};

  for (const [key, field] of Object.entries(value)) {
    if (key === "diagnostics" && Array.isArray(field) && field.some(isStamp)) {
      const kept = field.filter((item) => !isStamp(item));

      changed = true;

      if (kept.length > 0) {
        next[key] = kept;
      }

      continue;
    }

    const shortened =
      Predicate.isString(field) && walk.mode === "stream"
        ? cut(field)
        : Option.none<string>();

    if (Option.isSome(shortened)) {
      changed = true;
      truncated = true;
      next[key] = shortened.value;

      continue;
    }

    const projected = projectValue(field, walk);

    changed ||= projected !== field;
    next[key] = projected;
  }

  if (truncated) {
    next.truncated = true;
  }

  return changed ? next : value;
};

const imageAttachments = (data: JsonValue | undefined) => {
  if (data === undefined || !isRecord(data)) {
    return [];
  }

  const { attachments } = data;

  if (!Array.isArray(attachments)) {
    return [];
  }

  const ids: Array<string> = [];

  for (const attachment of attachments) {
    if (isRecord(attachment)) {
      const { id, mimeType } = attachment;

      if (
        Predicate.isString(id) &&
        Predicate.isString(mimeType) &&
        mimeType.startsWith("image/")
      ) {
        ids.push(id);
      }
    }
  }

  return ids;
};

const attachmentRef = (ids: ReadonlyArray<string>, index: number) =>
  Option.map(Option.fromUndefinedOr(ids[index]), (attachmentId) =>
    AttachmentImageRef.make({ attachmentId })
  );

const entryJson = (entry: EntryRecord): JsonValue =>
  isJsonValue(entry)
    ? entry
    : {
        id: entry.id,
        conversationId: entry.conversationId,
        kind: HIDDEN_ENTRY_KIND,
      };

export interface EntryImage {
  readonly mimeType: string;
  readonly data: string;
}

const collectImages = (value: JsonValue, images: Array<EntryImage>) => {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectImages(item, images);
    }

    return;
  }

  if (!isRecord(value)) {
    return;
  }

  const { data, mimeType, type } = value;

  if (type === "image" && Predicate.isString(data)) {
    images.push({
      mimeType: Predicate.isString(mimeType)
        ? mimeType
        : "application/octet-stream",
      data,
    });

    return;
  }

  for (const [key, field] of Object.entries(value)) {
    if (!(
      key === "diagnostics" &&
      Array.isArray(field) &&
      field.some(isStamp)
    )) {
      collectImages(field, images);
    }
  }
};

export const entryImages = (entry: EntryRecord): ReadonlyArray<EntryImage> => {
  if (HIDDEN_KINDS.has(entry.kind)) {
    return [];
  }

  const images: Array<EntryImage> = [];

  collectImages(entryJson(entry), images);

  return images;
};

const projectEntryJson = (entry: EntryRecord, mode: ProjectionMode) => {
  if (HIDDEN_KINDS.has(entry.kind)) {
    return {
      id: entry.id,
      conversationId: entry.conversationId,
      kind: HIDDEN_ENTRY_KIND,
    };
  }

  const attachments = imageAttachments(entry.data);

  return projectValue(entryJson(entry), {
    mode,
    images: 0,
    imageRef: (index) =>
      Option.orElse(attachmentRef(attachments, index), () =>
        Option.some(EntryImageRef.make({ entryId: entry.id, index }))
      ),
  });
};

const streamCache = new WeakMap<EntryRecord, JsonValue>();

const projectEntryCached = (entry: EntryRecord) => {
  const cached = streamCache.get(entry);

  if (cached !== undefined) {
    return cached;
  }

  const projected = projectEntryJson(entry, "stream");

  streamCache.set(entry, projected);

  return projected;
};

const projectInbox = (doc: JsonRecord): JsonValue => {
  const { items } = doc;

  if (!Array.isArray(items)) {
    return projectValue(doc, {
      mode: "stream",
      images: 0,
      imageRef: () => Option.none(),
    });
  }

  const projected = items.map((item) => {
    if (!isRecord(item)) {
      return item;
    }

    const { entry } = item;

    const attachments = imageAttachments(
      entry !== undefined && isRecord(entry) ? entry.data : undefined
    );

    return projectValue(item, {
      mode: "stream",
      images: 0,
      imageRef: (index) => attachmentRef(attachments, index),
    });
  });

  return { ...doc, items: projected };
};

const projectDoc = (kind: string, doc: JsonRecord): JsonValue =>
  kind === "pi.inbox"
    ? projectInbox(doc)
    : projectValue(doc, {
        mode: "stream",
        images: 0,
        imageRef: () => Option.none(),
      });

const projectDocs = (docs: PiConversationView["docs"]) => {
  const visible: JsonRecord = {};

  for (const [kind, doc] of Object.entries(docs)) {
    if (VISIBLE.has(kind)) {
      visible[kind] = projectDoc(kind, doc);
    }
  }

  return visible;
};

export const projectDocument = (
  kind: string,
  doc: JsonRecord
): Option.Option<JsonValue> =>
  VISIBLE.has(kind) ? Option.some(projectDoc(kind, doc)) : Option.none();

export const isStreamDocument = (kind: string): boolean =>
  kind.startsWith("cairn.") && VISIBLE.has(kind);

const projectConversation = (record: PiConversationView["conversation"]) => {
  const conversation: JsonRecord = { id: record.id };

  if (record.parent !== undefined) {
    conversation.parent = {
      conversationId: record.parent.conversationId,
      at: record.parent.at,
    };
  }

  if (record.owner !== undefined) {
    conversation.owner = {
      conversationId: record.owner.conversationId,
      taskId: record.owner.taskId,
    };
  }

  return conversation;
};

export const projectViewJson = (
  view: PiConversationView,
  offset = 0
): JsonRecord => ({
  conversation: projectConversation(view.conversation),
  entries: (offset === 0 ? view.entries : view.entries.slice(offset)).map(
    projectEntryCached
  ),
  docs: projectDocs(view.docs),
});

const sizeCache = new WeakMap<EntryRecord, number>();

export const entryWireBytes = (entry: EntryRecord): number => {
  const cached = sizeCache.get(entry);

  if (cached !== undefined) {
    return cached;
  }

  const size = encoder.encode(JSON.stringify(projectEntryCached(entry))).length;

  sizeCache.set(entry, size);

  return size;
};

const decodeView = Schema.decodeUnknownResult(ConversationView);

const decodeEntry = Schema.decodeUnknownResult(Entry);

const decodeOps = Schema.decodeUnknownResult(Schema.Array(Op));

const wireError = (what: string) => (cause: Schema.SchemaError) =>
  new ThreadWireError({
    message: `The thread projection built ${what} the protocol refuses: ${cause.message}`,
  });

export const decodeProjectedView = (
  json: JsonRecord
): Result.Result<ConversationView, ThreadWireError> =>
  Result.mapError(decodeView(json), wireError("a view"));

export const diffProjected = (
  previous: JsonRecord,
  next: JsonRecord
): Result.Result<ReadonlyArray<Op>, ThreadWireError> =>
  Result.mapError(decodeOps(diffRevisions(previous, next)), wireError("ops"));

export const projectView = (
  view: PiConversationView
): Result.Result<ConversationView, ThreadWireError> =>
  Result.mapError(decodeView(projectViewJson(view)), wireError("a view"));

export const projectEntry = (
  entry: EntryRecord,
  mode: ProjectionMode
): Result.Result<Entry, ThreadWireError> =>
  Result.mapError(
    decodeEntry(
      mode === "stream"
        ? projectEntryCached(entry)
        : projectEntryJson(entry, mode)
    ),
    wireError("an entry")
  );

export interface WireProjector {
  snapshot(
    view: PiConversationView
  ): Result.Result<ConversationView, ThreadWireError>;
  advance(
    view: PiConversationView
  ): Result.Result<ReadonlyArray<Op>, ThreadWireError>;
}

export const wireProjector = (): WireProjector => {
  let previous: JsonRecord = {};

  return {
    snapshot: (view) => {
      previous = projectViewJson(view);

      return decodeProjectedView(previous);
    },
    advance: (view) => {
      const next = projectViewJson(view);
      const ops = diffProjected(previous, next);

      previous = next;

      return ops;
    },
  };
};
