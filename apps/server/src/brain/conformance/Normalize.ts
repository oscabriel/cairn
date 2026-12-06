import {
  approvalRecordsOf,
  pendingRequests,
  settledLines,
} from "@cairn/client-logic/PendingRequests";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ConversationView, Entry } from "@cairn/protocol/Thread";
import { Option, Predicate } from "effect";
import type { Schema } from "effect";

import type { LiveThreadState } from "../HarnessSeam.ts";
import { HIDDEN_ENTRY_KIND } from "../ThreadWire.ts";

type Json = Schema.Json;

const isRecord = (value: Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const isList = (value: Json | undefined): value is Schema.JsonArray =>
  Array.isArray(value);

const LONG_TEXT_CHARS = 8192;

export const normalizeText = (text: string) =>
  text.length <= LONG_TEXT_CHARS
    ? text
    : `${text.slice(0, 16)}…[${String(text.length)} chars]…${text.slice(-40)}`;

const textOf = (content: Json | undefined): string => {
  if (Predicate.isString(content)) {
    return normalizeText(content);
  }

  if (!isList(content)) {
    return "";
  }

  return normalizeText(
    content
      .flatMap((part) =>
        isRecord(part) && part.type === "text" && Predicate.isString(part.text)
          ? [part.text]
          : []
      )
      .join("")
  );
};

const countImages = (content: Json | undefined) =>
  isList(content)
    ? content.filter((part) => isRecord(part) && part.type === "image").length
    : 0;

const toolCallsOf = (content: Json | undefined) =>
  isList(content)
    ? content.flatMap((part) =>
        isRecord(part) &&
        part.type === "toolCall" &&
        Predicate.isString(part.name)
          ? [part.name]
          : []
      )
    : [];

export const normalizeEntry = (entry: Entry): Json => {
  const message = Option.fromUndefinedOr(entry.model?.[0]).pipe(
    Option.filter(isRecord)
  );

  const role = Option.flatMap(message, (found) =>
    Predicate.isString(found.role) ? Option.some(found.role) : Option.none()
  );

  const content = Option.match(message, {
    onNone: () => null,
    onSome: (found) => found.content ?? null,
  });

  const toolName =
    Option.isSome(message) && Predicate.isString(message.value.toolName)
      ? message.value.toolName
      : null;

  return {
    kind: entry.kind,
    role: Option.getOrNull(role),
    text: textOf(content),
    images: countImages(content),
    toolCalls: toolCallsOf(content),
    toolName,
    isError:
      toolName === null
        ? null
        : Option.isSome(message) && message.value.isError === true,
  };
};

export const visibleEntries = (entries: ReadonlyArray<Entry>) =>
  entries.filter((entry) => entry.kind !== HIDDEN_ENTRY_KIND);

export const normalizeEntries = (entries: ReadonlyArray<Entry>) =>
  visibleEntries(entries).map(normalizeEntry);

const viewFields = (view: ConversationView) => {
  const transcript = normalizeEntries(view.entries);

  const inbox = view.docs["pi.inbox"];
  const items = isRecord(inbox) && isList(inbox.items) ? inbox.items : [];

  const queue = items.flatMap((item) =>
    isRecord(item) && item.mode !== "write"
      ? [{ mode: item.mode ?? null, text: textOf(item.content) }]
      : []
  );

  const live = view.docs["pi.live"];
  const running = isRecord(live) && isRecord(live.run);

  const approvalsDoc = view.docs["cairn.approvals"];

  const records =
    isRecord(approvalsDoc) && isRecord(approvalsDoc.items)
      ? Object.values(approvalsDoc.items).filter(isRecord)
      : [];

  const byAge = records.toSorted(
    (a, b) => Number(a.askedAt ?? 0) - Number(b.askedAt ?? 0)
  );

  const approvals = byAge.map((record) => ({
    status: record.status ?? null,
    tool: record.tool ?? null,
  }));

  const decisions = byAge.map((record) => ({
    status: record.status ?? null,
    decidedBy: isRecord(record.decidedBy)
      ? (record.decidedBy.kind ?? null)
      : null,
    reason: record.reason ?? null,
  }));

  const agent = view.docs["pi.agent"];
  const registry = view.docs["cairn.subagents"];

  const subagents =
    isRecord(registry) && isRecord(registry.items)
      ? Object.values(registry.items)
          .filter(isRecord)
          .toSorted((a, b) =>
            JSON.stringify(a.threadId ?? null).localeCompare(
              JSON.stringify(b.threadId ?? null)
            )
          )
          .map((item) => ({
            status: item.status ?? null,
            settlements: isList(item.settlements) ? item.settlements.length : 0,
            delivered: item.delivered ?? null,
            questions: isRecord(item.questions)
              ? Object.values(item.questions)
                  .map((question) =>
                    isRecord(question) && Predicate.isString(question.state)
                      ? question.state
                      : "unreadable"
                  )
                  .toSorted()
              : [],
            model:
              isRecord(item.dispatch) &&
              isRecord(item.dispatch.resolved) &&
              isRecord(item.dispatch.resolved.model)
                ? item.dispatch.resolved.model
                : null,
          }))
      : [];

  const index = view.docs["cairn.escalations"];

  const escalations =
    isRecord(index) && isRecord(index.items)
      ? Object.values(index.items)
          .filter(isRecord)
          .toSorted(
            (a, b) => Number(a.escalatedAt ?? 0) - Number(b.escalatedAt ?? 0)
          )
          .map((entry) => ({
            status: entry.status ?? null,
            why: entry.why ?? null,
          }))
      : [];

  const fields: Record<string, Json> = {};

  if (subagents.length > 0) {
    fields.subagents = subagents;
  }

  if (escalations.length > 0) {
    fields.escalations = escalations;
  }

  return {
    ...fields,
    transcript,
    transcriptLength: transcript.length,
    queue,
    queueLength: queue.length,
    running,
    approvals,
    pendingApprovals: approvals.filter((item) => item.status === "pending")
      .length,
    decisions,
    model: isRecord(agent) && isRecord(agent.model) ? agent.model : null,
    thinkingLevel:
      isRecord(agent) && Predicate.isString(agent.thinkingLevel)
        ? agent.thinkingLevel
        : null,
  };
};

export const normalizeView = (view: ConversationView): Json => viewFields(view);

export const normalizeDeviceView = (view: ConversationView): Json => {
  const records = approvalRecordsOf(view.docs["cairn.approvals"]);

  const card = pendingRequests(records).map((request) => ({
    tool: request.record.tool,
    body: request.body._tag,
    position: request.position,
    total: request.total,
  }));

  const lines = settledLines(records).map((line) => ({
    status: line.status,
    text: line.text,
    answers: line.answers.map(
      (answered) => `${answered.header}: ${answered.text}`
    ),
  }));

  return { ...viewFields(view), card, lines };
};

export const normalizeInspection = (
  states: ReadonlyArray<LiveThreadState>,
  aliasOf: (threadId: ThreadId) => string,
  rank: (threadId: ThreadId) => number
): Json =>
  states
    .toSorted((a, b) => rank(a.threadId) - rank(b.threadId))
    .map((state) => {
      const read = {
        thread: aliasOf(state.threadId),
        running: Option.isSome(state.runId),
        queueLength: state.queueLength,
        pending: state.pendingApprovals
          .toSorted((a, b) => a.askedAt - b.askedAt)
          .map((record) => ({
            kind: record.kind,
            route: record.route,
            origin: Option.match(record.origin, {
              onNone: () => null,
              onSome: aliasOf,
            }),
          })),
      };

      return Option.match(state.lastRunFailure, {
        onNone: (): Json => read,
        onSome: (last): Json => ({ ...read, failure: last.failure.class }),
      });
    });

export const pendingApprovalIds = (view: ConversationView) => {
  const approvalsDoc = view.docs["cairn.approvals"];

  const records =
    isRecord(approvalsDoc) && isRecord(approvalsDoc.items)
      ? Object.values(approvalsDoc.items).filter(isRecord)
      : [];

  return records
    .filter((record) => record.status === "pending")
    .toSorted((a, b) => Number(a.askedAt ?? 0) - Number(b.askedAt ?? 0))
    .flatMap((record) => (Predicate.isString(record.id) ? [record.id] : []));
};

export const COMMITTED_MESSAGE_KINDS: ReadonlySet<string> = new Set([
  "pi.user",
  "cairn.user",
  "pi.assistant",
]);

export const statusesIn = (
  view: ConversationView,
  kind: string,
  key: string
): ReadonlyMap<string, string> => {
  const doc = view.docs[kind];

  const records =
    isRecord(doc) && isRecord(doc.items)
      ? Object.values(doc.items).filter(isRecord)
      : [];

  return new Map(
    records.flatMap((record) => {
      const id = record[key];

      return Predicate.isString(id) && Predicate.isString(record.status)
        ? [[id, record.status] as const]
        : [];
    })
  );
};

export const valueAt = (
  value: Json,
  path: ReadonlyArray<string | number>
): Option.Option<Json> => {
  let current: Json = value;

  for (const segment of path) {
    if (isList(current) && Predicate.isNumber(segment)) {
      const item: Json | undefined = current.at(segment);

      if (item === undefined) {
        return Option.none();
      }

      current = item;
    } else if (
      isRecord(current) &&
      Predicate.isString(segment) &&
      Object.hasOwn(current, segment)
    ) {
      const field: Json | undefined = current[segment];

      if (field === undefined) {
        return Option.none();
      }

      current = field;
    } else {
      return Option.none();
    }
  }

  return Option.some(current);
};

export const jsonEquals = (a: Json, b: Json): boolean => {
  if (isList(a) && isList(b)) {
    return (
      a.length === b.length &&
      a.every((item, i) => jsonEquals(item, b[i] ?? null))
    );
  }

  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);

    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (key) =>
          Object.hasOwn(b, key) && jsonEquals(a[key] ?? null, b[key] ?? null)
      )
    );
  }

  return a === b;
};

export const jsonContains = (expected: Json, actual: Json): boolean => {
  if (isRecord(expected)) {
    return (
      isRecord(actual) &&
      Object.entries(expected).every(
        ([key, value]) =>
          Object.hasOwn(actual, key) && jsonContains(value, actual[key] ?? null)
      )
    );
  }

  return jsonEquals(expected, actual);
};
