import path from "node:path";

import { Effect, FileSystem, Option } from "effect";

export const FAVICON_MAX_BYTES = 512 * 1024;

export const ICON_SOURCE_MAX_BYTES = 1024 * 1024;

export const FAVICON_CANDIDATES: ReadonlyArray<string> = [
  "favicon.svg",
  "favicon.ico",
  "favicon.png",
  "public/favicon.svg",
  "public/favicon.ico",
  "public/favicon.png",
  "app/favicon.ico",
  "app/favicon.png",
  "app/icon.svg",
  "app/icon.png",
  "app/icon.ico",
  "src/favicon.ico",
  "src/favicon.svg",
  "src/app/favicon.ico",
  "src/app/icon.svg",
  "src/app/icon.png",
  "assets/icon.svg",
  "assets/icon.png",
  "assets/logo.svg",
  "assets/logo.png",
  ".idea/icon.svg",
];

export const ICON_SOURCE_FILES: ReadonlyArray<string> = [
  "index.html",
  "public/index.html",
  "app/routes/__root.tsx",
  "src/routes/__root.tsx",
  "app/root.tsx",
  "src/root.tsx",
  "src/index.html",
];

const MEDIA_TYPES: ReadonlyMap<string, string> = new Map([
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
]);

const LINK_ICON_HTML =
  /<link\b(?=[^>]*\brel=["'](?:icon|shortcut icon)["'])(?=[^>]*\bhref=["'](?<href>[^"'?]+))[^>]*>/iu;

const ICON_REL = /\brel\s*:\s*["'](?:icon|shortcut icon)["']/iu;

const ICON_HREF = /\bhref\s*:\s*["'](?<href>[^"'?]+)/iu;

export const iconHrefOf = (source: string): Option.Option<string> => {
  const link = LINK_ICON_HTML.exec(source)?.groups?.href;

  if (link !== undefined && link !== "") {
    return Option.some(link);
  }

  for (const run of source.split("}")) {
    if (!ICON_REL.test(run)) {
      continue;
    }

    const href = ICON_HREF.exec(run)?.groups?.href;

    if (href !== undefined && href !== "") {
      return Option.some(href);
    }
  }

  return Option.none();
};

export interface Favicon {
  readonly path: string;
  readonly mediaType: string;
}

export const faviconMediaType = (file: string): Option.Option<string> =>
  Option.fromUndefinedOr(MEDIA_TYPES.get(path.extname(file).toLowerCase()));

const isWithin = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);

  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
};

export const findFavicon = Effect.fn("ProjectFavicon.findFavicon")(function* (
  workspaceRoot: string
) {
  const fileSystem = yield* FileSystem.FileSystem;

  const root = yield* fileSystem.realPath(workspaceRoot).pipe(Effect.option);

  if (Option.isNone(root)) {
    return Option.none<Favicon>();
  }

  const inside = Effect.fnUntraced(function* (relative: string) {
    const joined = path.resolve(root.value, relative);

    if (!isWithin(root.value, joined)) {
      return Option.none<string>();
    }

    const real = yield* fileSystem.realPath(joined).pipe(Effect.option);

    return Option.filter(real, (found) => isWithin(root.value, found));
  });

  const fileAt = Effect.fnUntraced(function* (relative: string, limit: number) {
    const real = yield* inside(relative);

    if (Option.isNone(real)) {
      return Option.none<string>();
    }

    const info = yield* fileSystem.stat(real.value).pipe(Effect.option);

    return Option.isSome(info) &&
      info.value.type === "File" &&
      Number(info.value.size) <= limit
      ? real
      : Option.none<string>();
  });

  const faviconAt = Effect.fnUntraced(function* (relative: string) {
    if (Option.isNone(faviconMediaType(relative))) {
      return Option.none<Favicon>();
    }

    const file = yield* fileAt(relative, FAVICON_MAX_BYTES);

    return Option.flatMap(file, (found) =>
      Option.map(faviconMediaType(found), (mediaType) => ({
        path: found,
        mediaType,
      }))
    );
  });

  for (const candidate of FAVICON_CANDIDATES) {
    const found = yield* faviconAt(candidate);

    if (Option.isSome(found)) {
      return found;
    }
  }

  for (const sourceFile of ICON_SOURCE_FILES) {
    const file = yield* fileAt(sourceFile, ICON_SOURCE_MAX_BYTES);

    const source = Option.isSome(file)
      ? yield* fileSystem.readFileString(file.value).pipe(Effect.option)
      : Option.none<string>();

    const href = Option.flatMap(source, iconHrefOf);

    if (Option.isNone(href)) {
      continue;
    }

    const clean = href.value.replace(/^\//u, "");

    for (const relative of [path.join("public", clean), clean]) {
      const found = yield* faviconAt(relative);

      if (Option.isSome(found)) {
        return found;
      }
    }
  }

  return Option.none<Favicon>();
});
