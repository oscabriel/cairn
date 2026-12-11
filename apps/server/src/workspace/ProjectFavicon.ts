import path from "node:path";

import { Effect, FileSystem, Option } from "effect";

import { FolderFiles, IMAGE_TYPES, kindOfName } from "./FolderFiles.ts";

export const MAX_FAVICON_BYTES = 512 * 1024;

export const MAX_ICON_SOURCE_BYTES = 512 * 1024;

export const FAVICON_CANDIDATES: ReadonlyArray<string> = [
  "favicon.svg",
  "favicon.ico",
  "favicon.png",
  "public/favicon.svg",
  "public/favicon.ico",
  "public/favicon.png",
  "web/public/favicon.svg",
  "web/public/favicon.ico",
  "web/public/favicon.png",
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
  "src/index.html",
  "web/index.html",
];

export const FALLBACK_FAVICON_CANDIDATES: ReadonlyArray<string> = [
  "web/favicon.png",
];

export interface ProjectFaviconFile {
  readonly relative: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

const HTML_COMMENT = /<!--[\s\S]*?(?:--!?>|$)/gu;

const LINK_TAG = /<link\b[^>]*>/giu;

const ATTRIBUTE =
  /(?<name>[^\s"'<>/=]+)(?:\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<bare>[^\s"'=<>`]+)))?/gu;

const SCHEME_OR_HOST = /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu;

const textDecoder = new TextDecoder();

const decodeHref = Option.liftThrowable((raw: string) =>
  decodeURIComponent(raw)
);

const attributesOf = (tag: string): ReadonlyMap<string, string> =>
  new Map(
    [...tag.slice("<link".length).matchAll(ATTRIBUTE)].map(({ groups }) => [
      (groups?.name ?? "").toLowerCase(),
      (groups?.double ?? groups?.single ?? groups?.bare ?? "").replaceAll(
        "&amp;",
        "&"
      ),
    ])
  );

export const iconHrefsOf = (html: string): ReadonlyArray<string> =>
  [...html.replaceAll(HTML_COMMENT, "").matchAll(LINK_TAG)].flatMap(([tag]) => {
    const attributes = attributesOf(tag);
    const rel = attributes.get("rel") ?? "";
    const href = (attributes.get("href") ?? "").trim();

    return rel.toLowerCase().split(/\s+/u).includes("icon") && href !== ""
      ? [href]
      : [];
  });

export const iconCandidatesOf = (
  href: string,
  sourceFile: string
): ReadonlyArray<string> => {
  if (SCHEME_OR_HOST.test(href)) {
    return [];
  }

  const bare = href.replace(/[?#].*$/u, "");
  const clean = Option.getOrElse(decodeHref(bare.replace(/^\/+/u, "")), () =>
    bare.replace(/^\/+/u, "")
  );

  if (clean === "" || clean.includes("\0")) {
    return [];
  }

  const sourceDir = path.posix.dirname(sourceFile);
  const absolute = bare.startsWith("/");
  const nested =
    sourceDir === "."
      ? []
      : [
          path.posix.join(
            sourceDir,
            absolute ? path.posix.join("public", clean) : clean
          ),
        ];

  return [path.posix.join("public", clean), clean, ...nested];
};

const isServedImage = (name: string): boolean => kindOfName(name) === "image";

const fileWithin = Effect.fnUntraced(function* (
  root: string,
  relative: string,
  maxBytes: number
) {
  const files = yield* FolderFiles;
  const fs = yield* FileSystem.FileSystem;
  const confined = yield* files.confine(root, relative).pipe(Effect.option);

  if (Option.isNone(confined)) {
    return Option.none<string>();
  }

  const info = yield* fs.stat(confined.value.real).pipe(Effect.option);
  const fits = Option.exists(
    info,
    (stat) => stat.type === "File" && Number(stat.size) <= maxBytes
  );

  return fits ? Option.some(confined.value.real) : Option.none<string>();
});

const imageAt = Effect.fnUntraced(function* (root: string, relative: string) {
  if (!isServedImage(relative)) {
    return Option.none<ProjectFaviconFile>();
  }

  const fs = yield* FileSystem.FileSystem;
  const real = yield* fileWithin(root, relative, MAX_FAVICON_BYTES);

  if (Option.isNone(real) || !isServedImage(real.value)) {
    return Option.none<ProjectFaviconFile>();
  }

  const bytes = yield* fs.readFile(real.value).pipe(Effect.option);

  return Option.flatMap(bytes, (read) =>
    Option.map(
      Option.fromUndefinedOr(
        IMAGE_TYPES.get(path.extname(real.value).toLowerCase())
      ),
      (mimeType): ProjectFaviconFile => ({
        relative,
        mimeType,
        bytes: read,
      })
    )
  );
});

const firstImage = Effect.fnUntraced(function* (
  root: string,
  candidates: ReadonlyArray<string>
) {
  for (const candidate of candidates) {
    const found = yield* imageAt(root, candidate);

    if (Option.isSome(found)) {
      return found;
    }
  }

  return Option.none<ProjectFaviconFile>();
});

const declaredIn = Effect.fnUntraced(function* (
  root: string,
  sourceFile: string
) {
  const fs = yield* FileSystem.FileSystem;
  const real = yield* fileWithin(root, sourceFile, MAX_ICON_SOURCE_BYTES);

  if (Option.isNone(real)) {
    return Option.none<ProjectFaviconFile>();
  }

  const source = yield* fs.readFile(real.value).pipe(Effect.option);

  if (Option.isNone(source)) {
    return Option.none<ProjectFaviconFile>();
  }

  return yield* firstImage(
    root,
    iconHrefsOf(textDecoder.decode(source.value)).flatMap((href) =>
      iconCandidatesOf(href, sourceFile)
    )
  );
});

export const findProjectFavicon = Effect.fn("ProjectFavicon.find")(function* (
  root: string
) {
  const known = yield* firstImage(root, FAVICON_CANDIDATES);

  if (Option.isSome(known)) {
    return known;
  }

  for (const sourceFile of ICON_SOURCE_FILES) {
    const declared = yield* declaredIn(root, sourceFile);

    if (Option.isSome(declared)) {
      return declared;
    }
  }

  return yield* firstImage(root, FALLBACK_FAVICON_CANDIDATES);
});
