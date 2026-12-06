// The client's routes: the hero at `/`, a thread at `/t/<threadId>`, a new draft at
// `/new/<draftId>`, the settings page and the usage page. Built on `effect/ui`'s `Route.union`,
// so parsing, printing (`href`) and `BrowserRouter` share one definition.

import { ThreadId } from "@cairn/protocol/Ids";
import { Option, Schema } from "effect";
import { Route } from "effect/ui";

/** Every page the client can show. A `/t/<id>` whose id is not a `ThreadId` falls through to `NotFound`. */
export const AppRoute = Route.union({
  Hero: Route.make("/"),
  Thread: Route.make("/t/:threadId", { params: { threadId: ThreadId } }),
  Draft: Route.make("/new/:draftId", { params: { draftId: Schema.String } }),
  Settings: Route.make("/settings"),
  Usage: Route.make("/usage"),
  NotFound: Route.make("/*"),
});

export type AppRoute = typeof AppRoute.Type;

/** Printed path for `/` (the hero). */
export const heroHref = (): string => AppRoute.Hero.href();

/** Printed path for `/t/<threadId>`. */
export const threadHref = (threadId: ThreadId): string =>
  AppRoute.Thread.href({ params: { threadId } });

/** Printed path for `/new/<draftId>`. */
export const draftHref = (draftId: string): string =>
  AppRoute.Draft.href({ params: { draftId } });

/** Printed path for `/settings`. */
export const settingsHref = (): string => AppRoute.Settings.href();

/** Printed path for `/usage`. */
export const usageHref = (): string => AppRoute.Usage.href();

/** Parses a path or URL string into an `AppRoute`, falling back to `NotFound`. */
export const parseAppRoute = (path: string): AppRoute =>
  Option.getOrElse(AppRoute.parse(path), () =>
    AppRoute.NotFound({ params: { "*": path.replace(/^\/+/u, "") } })
  );
