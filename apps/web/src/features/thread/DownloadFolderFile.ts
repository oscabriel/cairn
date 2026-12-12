import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { BrainAccess, BrainUnavailable } from "../../queries/BrainAccess.ts";
import { BrainHttp, BrainRequestFailed } from "../../queries/BrainHttp.ts";
import { callFailureText } from "../Describe.ts";

export const folderDownloadFailureText = (
  failure: BrainRequestFailed | BrainUnavailable
): string => `The file did not download. ${callFailureText(failure)}`;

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
    const minted = yield* http.mintAssetUrl(target, {
      resource: { _tag: "ThreadFile", threadId, path },
      download: true,
    });

    return yield* saveFrom(`${target.baseUrl}${minted.url}`, fileNameOf(path));
  });

export class DownloadFolderFile extends Command.Service<DownloadFolderFile>()(
  "cairn/web/DownloadFolderFile",
  {
    args: { brainId: BrainId, threadId: ThreadId, path: Schema.String },
    error: Schema.Union([BrainRequestFailed, BrainUnavailable]),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      return downloadFolderFileWith(yield* BrainAccess, yield* BrainHttp);
    })
  );
}
