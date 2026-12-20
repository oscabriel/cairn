import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

export type DetailResult = AsyncResult.AsyncResult<
  { readonly state: Option.Option<ThreadDetail> },
  unknown
>;

export const detailOf = (result: DetailResult): Option.Option<ThreadDetail> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

export const threadOf = (result: DetailResult): Option.Option<ThreadRecord> =>
  Option.flatMap(detailOf(result), ({ thread }) =>
    thread._tag === "Thread" ? Option.some(thread) : Option.none()
  );

const onAHand = (thread: ThreadRecord): boolean =>
  thread.workspace._tag === "HandFolder";

export const usesHand = (detail: Option.Option<ThreadDetail>): boolean =>
  Option.exists(
    detail,
    ({ children, thread }) =>
      (thread._tag === "Thread" && onAHand(thread)) ||
      children.some((child) => onAHand(child.thread))
  );
