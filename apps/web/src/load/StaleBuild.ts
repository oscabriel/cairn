import { Duration, Effect, Option, Schema } from "effect";

import { BOOT_ELEMENT_ID } from "../shell/ShellStore.ts";

const BootBuild = Schema.Struct({ build: Schema.String });

const decodeBootBuild = Schema.decodeEffect(
  Schema.fromJsonString(Schema.NullOr(BootBuild))
);

export const RELOADED_FOR_KEY = "cairn:reloaded-for";

export const readPageBuild: Effect.Effect<Option.Option<string>> = Effect.gen(
  function* () {
    const text = yield* Effect.sync(() =>
      Option.fromNullishOr(
        document.querySelector(`#${BOOT_ELEMENT_ID}`)?.textContent
      )
    );

    if (Option.isNone(text)) {
      return Option.none<string>();
    }

    const boot = yield* decodeBootBuild(text.value);

    return Option.map(Option.fromNullOr(boot), ({ build }) => build);
  }
).pipe(Effect.orElseSucceed(() => Option.none<string>()));

export const shouldReload = (
  pageBuild: Option.Option<string>,
  serverBuild: string,
  reloadedFor: Option.Option<string>
): boolean =>
  Option.exists(pageBuild, (build) => build !== serverBuild) &&
  !Option.contains(reloadedFor, serverBuild);

class StorageUnavailable extends Schema.TaggedError<StorageUnavailable>()(
  "StorageUnavailable",
  { cause: Schema.Defect() }
) {}

const readReloadedFor = Effect.try({
  try: () => Option.fromNullishOr(sessionStorage.getItem(RELOADED_FOR_KEY)),
  catch: (cause) => new StorageUnavailable({ cause }),
}).pipe(Effect.orElseSucceed(() => Option.none<string>()));

const rememberReload = (build: string) =>
  Effect.try({
    try: () => {
      sessionStorage.setItem(RELOADED_FOR_KEY, build);
    },
    catch: (cause) => new StorageUnavailable({ cause }),
  }).pipe(Effect.ignore);

export const reloadIfStale = Effect.fn("StaleBuild.reloadIfStale")(function* (
  build: string
) {
  const page = yield* readPageBuild;
  const reloadedFor = yield* readReloadedFor;

  if (shouldReload(page, build, reloadedFor)) {
    yield* rememberReload(build);
    yield* Effect.sync(() => {
      location.reload();
    });
  }
});

export const BUILD_PATH = "/api/build";

const ServerBuild = Schema.Struct({ build: Schema.String });

const decodeServerBuild = Schema.decodeEffect(
  Schema.fromJsonString(ServerBuild)
);

const BUILD_CHECK_TIMEOUT = Duration.seconds(5);

class ServerBuildUnknown extends Schema.TaggedError<ServerBuildUnknown>()(
  "ServerBuildUnknown",
  { status: Schema.Int, cause: Schema.Defect() }
) {}

const fetchServerBuild = Effect.tryPromise({
  try: async (signal) => {
    const response = await fetch(BUILD_PATH, { cache: "no-store", signal });

    return { status: response.status, text: await response.text() };
  },
  catch: (cause) => new ServerBuildUnknown({ status: 0, cause }),
});

export const checkServerBuild = Effect.gen(function* () {
  const answer = yield* fetchServerBuild;

  if (answer.status !== 200) {
    return yield* new ServerBuildUnknown({
      status: answer.status,
      cause: answer.text,
    });
  }

  const { build } = yield* decodeServerBuild(answer.text);

  return yield* reloadIfStale(build);
}).pipe(
  Effect.timeoutOption(BUILD_CHECK_TIMEOUT),
  Effect.ignore,
  Effect.withSpan("StaleBuild.checkServerBuild")
);
