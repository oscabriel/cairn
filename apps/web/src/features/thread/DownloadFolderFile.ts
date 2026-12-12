import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Duration, Effect, Match, Schema } from "effect";
import { Command } from "effect/ui";

import { BrainAccess, BrainUnavailable } from "../../queries/BrainAccess.ts";
import { BrainHttp, BrainRequestFailed } from "../../queries/BrainHttp.ts";
import { callFailureText } from "../Describe.ts";

export const DOWNLOAD_URL_KEPT_FOR = Duration.minutes(1);

export class FolderFileNotDownloadable extends Schema.TaggedError<FolderFileNotDownloadable>()(
  "FolderFileNotDownloadable",
  {
    path: Schema.String,
    reason: Schema.Literals(["binary", "too_large", "folder"]),
  }
) {}

const REFUSAL_TEXT: Readonly<
  Record<FolderFileNotDownloadable["reason"], (path: string) => string>
> = {
  binary: (path) =>
    `${path} is neither text, an image nor a PDF, so the brain does not serve it for download.`,
  too_large: (path) =>
    `${path} is larger than 1 MB, so it cannot be downloaded from here.`,
  folder: (path) =>
    `${path} is a folder. Download the files inside it one at a time.`,
};

export const folderDownloadRefusalText = (
  refusal: FolderFileNotDownloadable
): string => REFUSAL_TEXT[refusal.reason](refusal.path);

export const folderDownloadFailureText = (
  failure: BrainRequestFailed | BrainUnavailable | FolderFileNotDownloadable
): string =>
  Match.valueTags(failure, {
    FolderFileNotDownloadable: folderDownloadRefusalText,
    BrainRequestFailed: (failed) =>
      `The file did not download. ${callFailureText(failed)}`,
    BrainUnavailable: (failed) =>
      `The file did not download. ${callFailureText(failed)}`,
  });

const fileNameOf = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

const saveFrom = (href: string, name: string) =>
  Effect.sync(() => {
    const anchor = globalThis.document.createElement("a");

    anchor.href = href;
    anchor.download = name;
    anchor.rel = "noopener";
    anchor.hidden = true;
    globalThis.document.body.append(anchor);
    anchor.click();
    anchor.remove();
  });

const saveText = (content: string, name: string) =>
  Effect.gen(function* () {
    const url = yield* Effect.sync(() =>
      URL.createObjectURL(
        new Blob([content], { type: "text/plain;charset=utf-8" })
      )
    );

    yield* saveFrom(url, name);
    yield* Effect.forkDetach(
      Effect.sleep(DOWNLOAD_URL_KEPT_FOR).pipe(
        Effect.andThen(
          Effect.sync(() => {
            URL.revokeObjectURL(url);
          })
        )
      )
    );
  });

export interface FolderFileRequest {
  readonly brainId: BrainId;
  readonly threadId: ThreadId;
  readonly path: string;
}

export const downloadFolderFileWith = (
  access: BrainAccess["Service"],
  http: BrainHttp["Service"]
) =>
  Effect.fn("DownloadFolderFile")(function* ({
    brainId,
    threadId,
    path,
  }: FolderFileRequest) {
    const target = yield* access.targetOf(brainId);
    const read = yield* http.readFile(target, threadId, path);
    const name = fileNameOf(read.path);

    if (read.kind === "directory" || read.kind === "binary") {
      return yield* new FolderFileNotDownloadable({
        path,
        reason: read.kind === "directory" ? "folder" : "binary",
      });
    }

    if ("content" in read) {
      if (read.truncated) {
        return yield* new FolderFileNotDownloadable({
          path,
          reason: "too_large",
        });
      }

      return yield* saveText(read.content, name);
    }

    const minted = yield* http.mintAssetUrl(target, {
      resource: { _tag: "ThreadFile", threadId, path: read.path },
      download: true,
    });

    return yield* saveFrom(`${target.baseUrl}${minted.url}`, name);
  });

export class DownloadFolderFile extends Command.Service<DownloadFolderFile>()(
  "cairn/web/DownloadFolderFile",
  {
    args: { brainId: BrainId, threadId: ThreadId, path: Schema.String },
    error: Schema.Union([
      BrainRequestFailed,
      BrainUnavailable,
      FolderFileNotDownloadable,
    ]),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      return downloadFolderFileWith(yield* BrainAccess, yield* BrainHttp);
    })
  );
}
