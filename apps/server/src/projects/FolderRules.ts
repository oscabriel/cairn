import os from "node:os";
import path from "node:path";

import type { BrowseEntry, BrowseResult } from "@cairn/protocol/Projects";
import { NodeServices } from "@effect/platform-node";
import {
  Array as Arr,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Schema,
} from "effect";

import { ServerConfig } from "../Config.ts";
import { RepoIdentity } from "./RepoIdentity.ts";

export const MAX_BROWSE_ENTRIES = 500;

export interface FolderRulesConfig {
  readonly home: string;
  readonly deny: ReadonlyArray<string>;
}

export type FolderPurpose = "list" | "add";

export class FolderRefused extends Schema.TaggedError<FolderRefused>()(
  "FolderRefused",
  {
    message: Schema.String,
    path: Schema.String,
    reason: Schema.Literals([
      "not_absolute",
      "missing",
      "not_folder",
      "outside_home",
      "dot_folder",
      "denied",
      "home_itself",
      "holds_denied",
    ]),
  }
) {}

const within = (child: string, dir: string) =>
  child === dir || child.startsWith(`${dir}/`);

export const refusal = (
  real: string,
  rules: FolderRulesConfig
): Option.Option<FolderRefused> => {
  if (!within(real, rules.home)) {
    return Option.some(
      new FolderRefused({
        message: `${real} is outside the home directory. Pick a folder under ${rules.home}.`,
        path: real,
        reason: "outside_home",
      })
    );
  }

  if (
    path
      .relative(rules.home, real)
      .split("/")
      .some((part) => part.startsWith("."))
  ) {
    return Option.some(
      new FolderRefused({
        message: `${real} is a dot-folder or inside one. Pick a folder that is not hidden.`,
        path: real,
        reason: "dot_folder",
      })
    );
  }

  return Option.map(
    Option.fromNullishOr(rules.deny.find((dir) => within(real, dir))),
    (denied) =>
      new FolderRefused({
        message: `${real} is inside ${denied}, which holds Cairn's own data or a login. Pick another folder.`,
        path: real,
        reason: "denied",
      })
  );
};

export const addRefusal = (
  real: string,
  rules: FolderRulesConfig
): Option.Option<FolderRefused> =>
  refusal(real, rules).pipe(
    Option.orElse(() =>
      real === rules.home
        ? Option.some(
            new FolderRefused({
              message:
                "The home directory itself cannot be a project. Pick a folder inside it.",
              path: real,
              reason: "home_itself",
            })
          )
        : Option.map(
            Option.fromNullishOr(rules.deny.find((dir) => within(dir, real))),
            (held) =>
              new FolderRefused({
                message: `${real} holds ${held}, which keeps Cairn's own data or a login; a thread there could reach it. Pick a folder inside it instead.`,
                path: real,
                reason: "holds_denied",
              })
          )
    )
  );

const expandHome = (input: string, home: string) => {
  if (input === "~") {
    return home;
  }

  return input.startsWith("~/") ? path.join(home, input.slice(2)) : input;
};

const byName = Order.mapInput(
  Order.String,
  (entry: { readonly name: string }) => entry.name
);

export class FolderRules extends Context.Service<
  FolderRules,
  {
    readonly config: FolderRulesConfig;
    check(
      input: string,
      purpose: FolderPurpose
    ): Effect.Effect<string, FolderRefused>;
    browse(
      input: Option.Option<string>
    ): Effect.Effect<BrowseResult, FolderRefused>;
  }
>()("cairn/server/projects/FolderRules") {
  static readonly layerWith = (config: FolderRulesConfig) =>
    Layer.effect(
      FolderRules,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repos = yield* RepoIdentity;

        const realPath = (target: string) =>
          fs.realPath(target).pipe(Effect.option);

        const isFolder = (target: string) =>
          fs.stat(target).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false)
          );

        const check = Effect.fn("FolderRules.check")(function* (
          input: string,
          purpose: FolderPurpose
        ) {
          const expanded = expandHome(input.trim(), config.home);

          if (!path.isAbsolute(expanded)) {
            return yield* new FolderRefused({
              message: `${input} is not an absolute path. Give the full path of a folder under ${config.home}.`,
              path: input,
              reason: "not_absolute",
            });
          }

          const lexical = path.resolve(expanded);

          if (within(lexical, config.home)) {
            const early = refusal(lexical, config);

            if (Option.isSome(early)) {
              return yield* early.value;
            }
          }

          const real = yield* realPath(lexical);

          if (Option.isNone(real)) {
            return yield* new FolderRefused({
              message: `${lexical} does not exist. Pick an existing folder.`,
              path: lexical,
              reason: "missing",
            });
          }

          if (!(yield* isFolder(real.value))) {
            return yield* new FolderRefused({
              message: `${real.value} is not a folder. Pick a folder.`,
              path: real.value,
              reason: "not_folder",
            });
          }

          const why =
            purpose === "add"
              ? addRefusal(real.value, config)
              : refusal(real.value, config);

          return Option.isSome(why) ? yield* why.value : real.value;
        });

        const childEntry = Effect.fnUntraced(function* (
          dir: string,
          name: string
        ) {
          const full = path.join(dir, name);

          const isLink = yield* fs.readLink(full).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false)
          );

          const target = isLink ? yield* realPath(full) : Option.some(full);

          if (
            Option.isNone(target) ||
            Option.isSome(refusal(target.value, config)) ||
            !(yield* isFolder(target.value))
          ) {
            return Option.none<{ name: string; path: string }>();
          }

          return Option.some({ name, path: target.value });
        });

        const browse = Effect.fn("FolderRules.browse")(function* (
          input: Option.Option<string>
        ) {
          const dir = yield* check(
            Option.getOrElse(input, () => config.home),
            "list"
          );

          const names = yield* fs
            .readDirectory(dir)
            .pipe(Effect.orElseSucceed((): Array<string> => []));

          const visible = Arr.sort(
            names.filter((name) => !name.startsWith(".")),
            Order.String
          );

          const candidates = Arr.getSomes(
            yield* Effect.forEach(visible, (name) => childEntry(dir, name), {
              concurrency: 16,
            })
          ).slice(0, MAX_BROWSE_ENTRIES);

          const entries: Array<BrowseEntry> = yield* Effect.forEach(
            candidates,
            (candidate) =>
              Effect.map(repos.read(candidate.path), (info) => ({
                name: candidate.name,
                path: candidate.path,
                isGitRepo: info.isRepo,
              })),
            { concurrency: 16 }
          );

          return {
            path: dir,
            parent:
              dir === config.home
                ? Option.none<string>()
                : Option.some(path.dirname(dir)),
            entries: Arr.sort(entries, byName),
          };
        });

        return FolderRules.of({ config, check, browse });
      })
    );

  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const server = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;

      const real = (target: string) =>
        fs.realPath(target).pipe(Effect.orElseSucceed(() => target));

      const home = yield* real(os.homedir());

      const deny = yield* Effect.forEach(
        [
          server.dataDir,
          server.configDir,
          path.join(home, ".pi"),
          path.join(home, ".ssh"),
          path.join(home, ".claude"),
          path.join(home, ".config"),
          path.join(home, ".codex"),
          path.join(home, ".alchemy"),
          path.join(home, ".local", "share", "cairn"),
          path.join(home, ".local", "share", "docker"),
        ],
        real
      );

      return FolderRules.layerWith({ home, deny });
    })
  ).pipe(
    Layer.provide(RepoIdentity.layerNoDeps),
    Layer.provide(NodeServices.layer)
  );
}
