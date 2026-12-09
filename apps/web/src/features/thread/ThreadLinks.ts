import { ThreadId } from "@cairn/domain/Ids";
import type { BrainId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";

import { parseRoute } from "../../domain/Route.ts";

export const THREAD_LINK_PREFIX = "cairn-thread://v1/";

export const THREAD_LINK_PATH = "/_cairn/thread/";

export const SHORT_THREAD_ID_LENGTH = 15;

export interface ThreadLinkTarget {
  readonly title: Option.Option<string>;
  readonly projectTitle: Option.Option<string>;
}

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const percentDecoded = Option.liftThrowable((raw: string) =>
  decodeURIComponent(raw)
);

const ABSOLUTE_WEB_URL = /^https?:\/\//iu;

const writtenThreadId = (raw: string): Option.Option<ThreadId> =>
  Option.orElse(decodeThreadId(raw), () =>
    Option.flatMap(percentDecoded(raw), decodeThreadId)
  );

const unbracketed = (destination: string): string => {
  const trimmed = destination.trim();

  return trimmed.startsWith("<") && trimmed.endsWith(">")
    ? trimmed.slice(1, -1)
    : trimmed;
};

export const rewriteThreadDestination = (
  destination: string
): Option.Option<string> => {
  const href = unbracketed(destination);

  return href.startsWith(THREAD_LINK_PREFIX)
    ? Option.map(
        writtenThreadId(href.slice(THREAD_LINK_PREFIX.length)),
        (threadId) => `${THREAD_LINK_PATH}${encodeURIComponent(threadId)}`
      )
    : Option.none();
};

const pathOfWebUrl = (href: string): Option.Option<string> =>
  Option.map(
    Option.liftThrowable(() => new URL(href))(),
    (url) => url.pathname
  );

const brainPathOf = (href: string): Option.Option<string> => {
  if (ABSOLUTE_WEB_URL.test(href)) {
    return pathOfWebUrl(href);
  }

  return href.startsWith("/") && !href.startsWith("//")
    ? Option.some(href)
    : Option.none();
};

export const threadLinkOf = (
  href: string,
  brainId: BrainId
): Option.Option<ThreadId> => {
  if (href.startsWith(THREAD_LINK_PATH)) {
    return writtenThreadId(href.slice(THREAD_LINK_PATH.length));
  }

  if (href.startsWith(THREAD_LINK_PREFIX)) {
    return writtenThreadId(href.slice(THREAD_LINK_PREFIX.length));
  }

  return Option.flatMap(brainPathOf(href), (path) => {
    const route = parseRoute(path);

    return route._tag === "Thread" && route.brainId === brainId
      ? Option.some(route.threadId)
      : Option.none();
  });
};

export const isThreadLinkPath = (href: string): boolean =>
  href.startsWith(THREAD_LINK_PATH);

export const shortThreadId = (threadId: ThreadId): string =>
  threadId.slice(0, SHORT_THREAD_ID_LENGTH);
