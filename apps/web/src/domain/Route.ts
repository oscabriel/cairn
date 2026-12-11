import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

export const Route = UiSchema.TaggedEnum({
  Home: {},
  Onboarding: {},
  BrainHome: { brainId: BrainId },
  Thread: { brainId: BrainId, threadId: ThreadId },
  Usage: { brainId: BrainId },
  Scheduled: { brainId: BrainId },
  Workflows: { brainId: BrainId },
  Settings: { brainId: BrainId },
  NotFound: { path: Schema.String },
});

export type Route = typeof Route.Type;

const decodeBrainId = Schema.decodeUnknownOption(BrainId);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const decodeSegment = Option.liftThrowable((raw: string) =>
  decodeURIComponent(raw)
);

const pathOf = (location: string): string => {
  const unhashed = location.startsWith("#") ? location.slice(1) : location;
  const end = unhashed.search(/[?#]/u);
  const path = end === -1 ? unhashed : unhashed.slice(0, end);

  return path.startsWith("/") ? path : `/${path}`;
};

const segmentsOf = (path: string): Option.Option<ReadonlyArray<string>> => {
  const raw = path.split("/").filter((segment) => segment !== "");
  const decoded = raw.map(decodeSegment);

  return Option.all(decoded);
};

const brainRoute = (
  brainId: BrainId,
  rest: ReadonlyArray<string>,
  path: string
): Route => {
  if (rest.length === 0) {
    return Route.BrainHome({ brainId });
  }

  const [section, id, ...extra] = rest;

  if (extra.length > 0) {
    return Route.NotFound({ path });
  }

  if (section === "usage" && id === undefined) {
    return Route.Usage({ brainId });
  }

  if (section === "scheduled" && id === undefined) {
    return Route.Scheduled({ brainId });
  }

  if (section === "workflows" && id === undefined) {
    return Route.Workflows({ brainId });
  }

  if (section === "settings" && id === undefined) {
    return Route.Settings({ brainId });
  }

  if (section === "t" && id !== undefined) {
    return Option.match(decodeThreadId(id), {
      onNone: () => Route.NotFound({ path }),
      onSome: (threadId) => Route.Thread({ brainId, threadId }),
    });
  }

  return Route.NotFound({ path });
};

export const parseRoute = (location: string): Route => {
  const path = pathOf(location);
  const segments = segmentsOf(path);

  if (Option.isNone(segments)) {
    return Route.NotFound({ path });
  }

  const [first, second, ...rest] = segments.value;

  if (first === undefined) {
    return Route.Home();
  }

  if (first === "onboarding" && second === undefined) {
    return Route.Onboarding();
  }

  if (first === "b" && second !== undefined) {
    return Option.match(decodeBrainId(second), {
      onNone: () => Route.NotFound({ path }),
      onSome: (brainId) => brainRoute(brainId, rest, path),
    });
  }

  return Route.NotFound({ path });
};

const brainPath = (brainId: BrainId): string =>
  `/b/${encodeURIComponent(brainId)}`;

export const formatRoute = (route: Route): string =>
  Route.match(route, {
    Home: () => "/",
    Onboarding: () => "/onboarding",
    BrainHome: ({ brainId }) => brainPath(brainId),
    Thread: ({ brainId, threadId }) =>
      `${brainPath(brainId)}/t/${encodeURIComponent(threadId)}`,
    Usage: ({ brainId }) => `${brainPath(brainId)}/usage`,
    Scheduled: ({ brainId }) => `${brainPath(brainId)}/scheduled`,
    Workflows: ({ brainId }) => `${brainPath(brainId)}/workflows`,
    Settings: ({ brainId }) => `${brainPath(brainId)}/settings`,
    NotFound: ({ path }) => path,
  });

export const brainOfRoute = (route: Route): Option.Option<BrainId> =>
  Route.match(route, {
    Home: () => Option.none(),
    Onboarding: () => Option.none(),
    BrainHome: ({ brainId }) => Option.some(brainId),
    Thread: ({ brainId }) => Option.some(brainId),
    Usage: ({ brainId }) => Option.some(brainId),
    Scheduled: ({ brainId }) => Option.some(brainId),
    Workflows: ({ brainId }) => Option.some(brainId),
    Settings: ({ brainId }) => Option.some(brainId),
    NotFound: () => Option.none(),
  });
