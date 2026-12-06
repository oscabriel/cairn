import { ThreadId } from "@cairn/protocol/Ids";
import { Option, Schema } from "effect";
import { Route } from "effect/ui";

export const AppRoute = Route.union({
  Hero: Route.make("/"),
  Thread: Route.make("/t/:threadId", { params: { threadId: ThreadId } }),
  Draft: Route.make("/new/:draftId", { params: { draftId: Schema.String } }),
  Settings: Route.make("/settings"),
  Usage: Route.make("/usage"),
  NotFound: Route.make("/*"),
});

export type AppRoute = typeof AppRoute.Type;

export const heroHref = (): string => AppRoute.Hero.href();

export const threadHref = (threadId: ThreadId): string =>
  AppRoute.Thread.href({ params: { threadId } });

export const draftHref = (draftId: string): string =>
  AppRoute.Draft.href({ params: { draftId } });

export const settingsHref = (): string => AppRoute.Settings.href();

export const usageHref = (): string => AppRoute.Usage.href();

export const parseAppRoute = (path: string): AppRoute =>
  Option.getOrElse(AppRoute.parse(path), () =>
    AppRoute.NotFound({ params: { "*": path.replace(/^\/+/u, "") } })
  );
