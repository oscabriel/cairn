import type { BrainHealth } from "@cairn/domain/wire/Access";
import { Context, Effect, Option, Predicate, Schema } from "effect";

import type { BrainTarget } from "./BrainHttp.ts";

export const RELOADED_FOR_KEY = "cairn:reloaded-for-build";

export class PageReloadFailed extends Schema.TaggedError<PageReloadFailed>()(
  "PageReloadFailed",
  { build: Schema.String, cause: Schema.Defect() }
) {}

export interface PageBuildShape {
  readonly origin: Option.Option<string>;
  readonly build: Option.Option<string>;
  reloadFor(build: string): Effect.Effect<void>;
}

const env: Readonly<Record<string, unknown>> = import.meta.env;

export const builtPageBuild: Option.Option<string> = Option.filter(
  Option.fromUndefinedOr(env.CAIRN_WEB_BUILD),
  (build): build is string => Predicate.isString(build) && build !== ""
);

const reloadedFor = (): Option.Option<string> =>
  Option.fromNullishOr(globalThis.sessionStorage.getItem(RELOADED_FOR_KEY));

const reloadOnceFor = (build: string) =>
  Effect.try({
    try: () => {
      if (Option.contains(reloadedFor(), build)) {
        return false;
      }

      globalThis.sessionStorage.setItem(RELOADED_FOR_KEY, build);
      globalThis.location.reload();

      return true;
    },
    catch: (cause) => new PageReloadFailed({ build, cause }),
  }).pipe(
    Effect.flatMap((reloaded) =>
      reloaded
        ? Effect.logInfo(
            `PageBuild: the brain serves web build ${build}; reloading this page once to load it`
          )
        : Effect.logWarning(
            `PageBuild: the brain still serves web build ${build} after this page reloaded for it; staying on this page`
          )
    ),
    Effect.catchTag("PageReloadFailed", (failed) =>
      Effect.logWarning(
        `PageBuild: this page could not reload for the brain's web build ${failed.build}`,
        failed.cause
      )
    )
  );

export const PageBuild = Context.Reference<PageBuildShape>(
  "cairn/web/queries/PageBuild",
  {
    defaultValue: () =>
      "document" in globalThis
        ? {
            origin: Option.some(globalThis.location.origin),
            build: builtPageBuild,
            reloadFor: reloadOnceFor,
          }
        : {
            origin: Option.none(),
            build: Option.none(),
            reloadFor: () => Effect.void,
          },
  }
);

export const servesThisPage = (
  page: PageBuildShape,
  target: BrainTarget
): boolean => Option.contains(page.origin, new URL(target.baseUrl).origin);

export const staleBuildOf = (
  page: PageBuildShape,
  target: BrainTarget,
  health: BrainHealth
): Option.Option<string> =>
  servesThisPage(page, target)
    ? Option.flatMap(page.build, (loaded) =>
        Option.filter(health.build, (served) => served !== loaded)
      )
    : Option.none();

export const reloadIfStale = Effect.fnUntraced(function* (
  target: BrainTarget,
  health: BrainHealth
) {
  const page = yield* PageBuild;
  const stale = staleBuildOf(page, target, health);

  if (Option.isSome(stale)) {
    yield* page.reloadFor(stale.value);
  }
});
