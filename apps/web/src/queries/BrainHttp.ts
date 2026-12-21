import {
  BrowseHandFoldersRequest,
  ClearHandFolderRequest,
  HandAnswer,
  DiscoverHandRequest,
  HandCheckAnswer,
  HandDiscovery,
  HandFolderAnswer,
  HandFolderListing,
  HANDS_BROWSE_FOLDERS_PATH,
  HANDS_CHECK_PATH,
  HANDS_CLEAR_FOLDER_PATH,
  HANDS_DISCOVER_PATH,
  HANDS_PROBE_PATH,
  HANDS_REGISTER_PATH,
  HANDS_REMOVE_PATH,
  HANDS_SET_FOLDER_PATH,
  HANDS_UPDATE_PATH,
  NamedHandRequest,
  ProbeHandRequest,
  RegisterHandRequest,
  RemoveHandRequest,
  SetHandFolderRequest,
  UpdateHandRequest,
} from "@cairn/domain/HandRequests";
import type {
  ApprovalId,
  AttachmentId,
  ProjectId,
  ThreadId,
} from "@cairn/domain/Ids";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import type { Redacted } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import type { BrainUrl } from "../domain/BrainCatalog.ts";
import {
  AcceptedTurn,
  AssetUrl,
  AssetUrlRequest,
  AttachmentsRefused,
  AttachmentStatus,
  AuthDescriptor,
  BrainHealth,
  CloneRepoRequest,
  ConnectedProvider,
  ConnectProviderRequest,
  CreateRepoRequest,
  DirectoryListing,
  ExecutorLinked,
  ExecutorLinkRequest,
  ExecutorStatus,
  FileRead,
  FolderListing,
  IssuedCode,
  IssuedTicket,
  LinkedPeer,
  NewFolder,
  PairedDevice,
  PairingCodeRequest,
  PairRequest,
  PathSearchResult,
  PeerLinkRequest,
  ProviderMethods,
  RefreshProviderRequest,
  PushSubscribed,
  PushSubscription,
  Refusal,
  SlashCommandList,
  TurnRequest,
  UnavailableAttachment,
  UploadUrl,
  UploadUrlRequest,
  VapidKey,
  WhoAmI,
} from "./BrainWire.ts";
import type { CommandScope } from "./BrainWire.ts";
import { ChangesSummary, changesPath, FilePatch } from "./ChangesWire.ts";
import type { ChangesRange } from "./ChangesWire.ts";
import {
  contentSearchQuery,
  ContentSearchResult,
} from "./ContentSearchWire.ts";
import type { ContentSearchRequest } from "./ContentSearchWire.ts";
import { DeviceKeyFailed } from "./DeviceKeys.ts";
import { DeviceSessions, PROOF_HEADER } from "./DeviceSessions.ts";
import {
  HandHeldRefusal,
  HandFolderCleared,
  HandIsHeld,
  HandRemoved,
} from "./HandWire.ts";
import {
  CommitList,
  commitsPath,
  ReviewSummary,
  reviewPath,
} from "./ReviewWire.ts";
import type { ReviewRange } from "./ReviewWire.ts";
import { ThreadSearchResult, threadSearchPath } from "./ThreadSearchWire.ts";
import { ThreadToolsListing, threadToolsPath } from "./ThreadToolsWire.ts";
import { HISTORY_PAGE_LIMIT, TranscriptWindow } from "./TranscriptWire.ts";

export interface BrainTarget {
  readonly baseUrl: BrainUrl;
  readonly token: Option.Option<Redacted.Redacted>;
}

export const BrainOperation = Schema.Literals([
  "fetchDescriptor",
  "fetchHealth",
  "pairDevice",
  "issuePairingCode",
  "issueWsTicket",
  "whoami",
  "listProviderMethods",
  "connectProvider",
  "refreshProvider",
  "linkExecutor",
  "executorStatus",
  "listFolders",
  "listCommands",
  "cloneRepo",
  "createRepo",
  "linkPeer",
  "fetchVapidKey",
  "subscribePush",
  "unsubscribePush",
  "submitTurn",
  "fetchTranscriptHistory",
  "findInThread",
  "fetchTranscriptImage",
  "fetchProjectFavicon",
  "createUploadUrl",
  "attachmentStatus",
  "mintAssetUrl",
  "fetchAsset",
  "readFile",
  "listDirectory",
  "searchPaths",
  "searchContents",
  "searchThreads",
  "provideSecret",
  "fetchChanges",
  "fetchFilePatch",
  "changeQueued",
  "clearQueue",
  "fetchReview",
  "fetchReviewPatch",
  "fetchCommits",
  "stopBackgroundCommand",
  "listThreadTools",
  "closeTerminal",
  "discoverHand",
  "probeHand",
  "registerHand",
  "updateHand",
  "removeHand",
  "checkHand",
  "setHandFolder",
  "clearHandFolder",
  "browseHandFolders",
]);

export type BrainOperation = typeof BrainOperation.Type;

export const BrainRequestReason = Schema.Literals([
  "unreachable",
  "unauthenticated",
  "forbidden",
  "refused",
  "malformed",
  "invalid_input",
  "timeout",
]);

export type BrainRequestReason = typeof BrainRequestReason.Type;

export class BrainRequestFailed extends Schema.TaggedError<BrainRequestFailed>()(
  "BrainRequestFailed",
  {
    operation: BrainOperation,
    reason: BrainRequestReason,
    status: Schema.Option(Schema.Int),
    code: Schema.Option(Schema.String),
    detail: Schema.Option(Schema.String),
  }
) {}

export const SUBMIT_DEADLINE = Duration.seconds(60);

export const REQUEST_DEADLINE = Duration.seconds(30);

export const SLOW_REQUEST_AFTER = Duration.seconds(15);

export const SLOW_LONG_REQUEST_AFTER = Duration.minutes(2);

const LONG_OPERATIONS: ReadonlySet<BrainOperation> = new Set([
  "cloneRepo",
  "createRepo",
  "refreshProvider",
]);

export const deadlineOf = (
  operation: BrainOperation
): Option.Option<Duration.Duration> => {
  if (operation === "submitTurn") {
    return Option.some(SUBMIT_DEADLINE);
  }

  return LONG_OPERATIONS.has(operation)
    ? Option.none()
    : Option.some(REQUEST_DEADLINE);
};

export const slowAfterOf = (operation: BrainOperation): Duration.Duration =>
  LONG_OPERATIONS.has(operation) ? SLOW_LONG_REQUEST_AFTER : SLOW_REQUEST_AFTER;

export const SlowRequest = Schema.Struct({
  id: Schema.Int,
  operation: BrainOperation,
  startedAt: Schema.DateTimeUtc,
});

export type SlowRequest = typeof SlowRequest.Type;

export class AttachmentsUnavailable extends Schema.TaggedError<AttachmentsUnavailable>()(
  "AttachmentsUnavailable",
  { attachments: Schema.Array(UnavailableAttachment) }
) {}

export const ProvideSecretRequest = Schema.Struct({
  value: Schema.RedactedFromValue(Schema.String),
});

export const SecretProvided = Schema.Struct({ provided: Schema.Literal(true) });

export type SecretProvided = typeof SecretProvided.Type;

export const QueueItemChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("steer") }),
  Schema.Struct({ action: Schema.Literal("remove") }),
  Schema.Struct({ action: Schema.Literal("edit"), text: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("move"),
    before: Schema.OptionFromNullOr(Schema.Int),
  }),
]);

export type QueueItemChange = typeof QueueItemChange.Type;

export const QueueChanged = Schema.Struct({ outcome: Schema.String });

export type QueueChanged = typeof QueueChanged.Type;

const ClearQueueRequest = Schema.Struct({
  action: Schema.Literal("remove_all"),
});

export const QueueCleared = Schema.Struct({ removed: Schema.Int });

export const BackgroundCommandStopped = Schema.Struct({
  outcome: Schema.Literal("stopped"),
});

export type BackgroundCommandStopped = typeof BackgroundCommandStopped.Type;

export type QueueCleared = typeof QueueCleared.Type;

export interface HistoryPage {
  readonly beforeOffset: Option.Option<number>;
  readonly limit: Option.Option<number>;
  readonly through: Option.Option<number>;
}

const decodeRefusal = Schema.decodeUnknownOption(Refusal);

const decodeHandHeld = Schema.decodeUnknownOption(HandHeldRefusal);

const decodeAttachmentsRefused = Schema.decodeUnknownOption(AttachmentsRefused);

const reasonOfStatus = (status: number): BrainRequestReason => {
  if (status === 401) {
    return "unauthenticated";
  }

  return status === 403 ? "forbidden" : "refused";
};

const failure = (
  operation: BrainOperation,
  reason: BrainRequestReason,
  status: Option.Option<number> = Option.none(),
  code: Option.Option<string> = Option.none(),
  detail: Option.Option<string> = Option.none()
) => new BrainRequestFailed({ operation, reason, status, code, detail });

const urlOf = (target: BrainTarget, path: string): string =>
  `${target.baseUrl}${path}`;

const threadPath = (threadId: ThreadId, action: string): string =>
  `/api/threads/${encodeURIComponent(threadId)}/${action}`;

export const secretPath = (threadId: ThreadId, approvalId: ApprovalId) =>
  threadPath(threadId, `secrets/${encodeURIComponent(approvalId)}`);

export const queuePath = (
  threadId: ThreadId,
  submissionId: Option.Option<number>
): string =>
  threadPath(
    threadId,
    Option.match(submissionId, {
      onNone: () => "queue",
      onSome: (id) => `queue/${String(id)}`,
    })
  );

export const backgroundStopPath = (
  threadId: ThreadId,
  commandId: number
): string => threadPath(threadId, `background/${String(commandId)}/stop`);

export interface TranscriptImageRef {
  readonly entryId: number;
  readonly index: number;
}

export interface ImageBytes {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mimeType: string;
}

export interface TextHead {
  readonly text: string;
  readonly truncated: boolean;
}

interface BytesHead {
  readonly chunks: ReadonlyArray<Uint8Array>;
  readonly taken: number;
  readonly truncated: boolean;
}

const NO_BYTES: BytesHead = { chunks: [], taken: 0, truncated: false };

const withChunk =
  (limit: number) =>
  (head: BytesHead, chunk: Uint8Array): BytesHead => {
    const room = limit - head.taken;
    const kept = chunk.subarray(0, room);

    return {
      chunks: [...head.chunks, kept],
      taken: head.taken + kept.length,
      truncated: chunk.length > room,
    };
  };

const textOfHead = (head: BytesHead): TextHead => {
  const bytes = new Uint8Array(head.taken);

  let at = 0;

  for (const chunk of head.chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }

  return {
    text: new TextDecoder().decode(bytes, { stream: head.truncated }),
    truncated: head.truncated,
  };
};

export const transcriptImagePath = (
  threadId: ThreadId,
  image: TranscriptImageRef
): string =>
  threadPath(
    threadId,
    `entries/${String(image.entryId)}/images/${String(image.index)}`
  );

export const projectFaviconPath = (projectId: ProjectId): string =>
  `/api/projects/${encodeURIComponent(projectId)}/favicon`;

const attachmentPath = (attachmentId: AttachmentId): string =>
  `/api/attachments/${encodeURIComponent(attachmentId)}`;

const commandsPath = (scope: CommandScope): string =>
  scope._tag === "Thread"
    ? threadPath(scope.threadId, "commands")
    : `/api/projects/${encodeURIComponent(scope.projectId)}/commands`;

export const filePath = (
  threadId: ThreadId,
  action: "read" | "list",
  path: string
): string =>
  `${threadPath(threadId, `files/${action}`)}?path=${encodeURIComponent(path)}`;

export const ThreadFindMatch = Schema.Struct({
  offset: Schema.Int,
  entryId: Schema.Int,
  count: Schema.Int,
});

export type ThreadFindMatch = typeof ThreadFindMatch.Type;

export const ThreadFindResult = Schema.Struct({
  total: Schema.Int,
  matches: Schema.Array(ThreadFindMatch),
  truncated: Schema.Boolean,
});

export type ThreadFindResult = typeof ThreadFindResult.Type;

export const threadFindPath = (threadId: ThreadId, query: string): string =>
  `${threadPath(threadId, "find")}?q=${encodeURIComponent(query)}`;

export const pathSearchPath = (
  scope: CommandScope,
  query: string,
  limit: number
): string => {
  const base =
    scope._tag === "Thread"
      ? threadPath(scope.threadId, "files/search")
      : `/api/projects/${encodeURIComponent(scope.projectId)}/files/search`;

  return `${base}?q=${encodeURIComponent(query)}&limit=${String(limit)}`;
};

export const contentSearchPath = (
  threadId: ThreadId,
  request: ContentSearchRequest
): string =>
  `${threadPath(threadId, "files/contents")}?${contentSearchQuery(request)}`;

const authorized = (
  request: HttpClientRequest.HttpClientRequest
): HttpClientRequest.HttpClientRequest => HttpClientRequest.acceptJson(request);

const withBody = <B extends Schema.Top & { readonly EncodingServices: never }>(
  operation: BrainOperation,
  request: HttpClientRequest.HttpClientRequest,
  schema: B,
  body: B["Type"]
) =>
  HttpClientRequest.schemaBodyJson(schema)(request, body).pipe(
    Effect.mapError(() => failure(operation, "invalid_input"))
  );

const historyRequest = (
  target: BrainTarget,
  threadId: ThreadId,
  page: HistoryPage
) => {
  const base = authorized(
    HttpClientRequest.get(urlOf(target, threadPath(threadId, "history")))
  );
  const withOffset = Option.match(page.beforeOffset, {
    onNone: () => base,
    onSome: (offset) =>
      HttpClientRequest.setUrlParam(base, "beforeOffset", String(offset)),
  });

  const withLimit = HttpClientRequest.setUrlParam(
    withOffset,
    "limit",
    String(Option.getOrElse(page.limit, () => HISTORY_PAGE_LIMIT))
  );

  return Option.match(page.through, {
    onNone: () => withLimit,
    onSome: (offset) =>
      HttpClientRequest.setUrlParam(withLimit, "through", String(offset)),
  });
};

const foldersRequest = (target: BrainTarget, folder: Option.Option<string>) => {
  const base = authorized(HttpClientRequest.get(urlOf(target, "/api/folders")));

  return Option.match(folder, {
    onNone: () => base,
    onSome: (path) => HttpClientRequest.setUrlParam(base, "path", path),
  });
};

export class BrainHttp extends Context.Service<
  BrainHttp,
  {
    fetchDescriptor(
      target: BrainTarget
    ): Effect.Effect<AuthDescriptor, BrainRequestFailed>;
    fetchHealth(
      target: BrainTarget
    ): Effect.Effect<BrainHealth, BrainRequestFailed>;
    pairDevice(
      target: BrainTarget,
      request: PairRequest
    ): Effect.Effect<PairedDevice, BrainRequestFailed>;
    issuePairingCode(
      target: BrainTarget,
      request: PairingCodeRequest
    ): Effect.Effect<IssuedCode, BrainRequestFailed>;
    issueWsTicket(
      target: BrainTarget
    ): Effect.Effect<IssuedTicket, BrainRequestFailed>;
    fetchProjectFavicon(
      target: BrainTarget,
      projectId: ProjectId
    ): Effect.Effect<ImageBytes, BrainRequestFailed>;
    whoami(target: BrainTarget): Effect.Effect<WhoAmI, BrainRequestFailed>;
    listProviderMethods(
      target: BrainTarget
    ): Effect.Effect<ProviderMethods, BrainRequestFailed>;
    connectProvider(
      target: BrainTarget,
      request: ConnectProviderRequest
    ): Effect.Effect<ConnectedProvider, BrainRequestFailed>;
    refreshProvider(
      target: BrainTarget,
      request: RefreshProviderRequest
    ): Effect.Effect<ConnectedProvider, BrainRequestFailed>;
    linkExecutor(
      target: BrainTarget,
      request: ExecutorLinkRequest
    ): Effect.Effect<ExecutorLinked, BrainRequestFailed>;
    executorStatus(
      target: BrainTarget
    ): Effect.Effect<ExecutorStatus, BrainRequestFailed>;
    listFolders(
      target: BrainTarget,
      folder: Option.Option<string>
    ): Effect.Effect<FolderListing, BrainRequestFailed>;
    listCommands(
      target: BrainTarget,
      scope: CommandScope
    ): Effect.Effect<SlashCommandList, BrainRequestFailed>;
    cloneRepo(
      target: BrainTarget,
      request: CloneRepoRequest
    ): Effect.Effect<NewFolder, BrainRequestFailed>;
    createRepo(
      target: BrainTarget,
      request: CreateRepoRequest
    ): Effect.Effect<NewFolder, BrainRequestFailed>;
    linkPeer(
      target: BrainTarget,
      request: PeerLinkRequest
    ): Effect.Effect<LinkedPeer, BrainRequestFailed>;
    discoverHand(
      target: BrainTarget,
      request: typeof DiscoverHandRequest.Type
    ): Effect.Effect<HandDiscovery, BrainRequestFailed>;
    probeHand(
      target: BrainTarget,
      request: typeof ProbeHandRequest.Type
    ): Effect.Effect<typeof HandCheckAnswer.Type, BrainRequestFailed>;
    registerHand(
      target: BrainTarget,
      request: typeof RegisterHandRequest.Type
    ): Effect.Effect<typeof HandAnswer.Type, BrainRequestFailed>;
    updateHand(
      target: BrainTarget,
      request: typeof UpdateHandRequest.Type
    ): Effect.Effect<typeof HandAnswer.Type, BrainRequestFailed | HandIsHeld>;
    removeHand(
      target: BrainTarget,
      request: typeof RemoveHandRequest.Type
    ): Effect.Effect<HandRemoved, BrainRequestFailed | HandIsHeld>;
    checkHand(
      target: BrainTarget,
      request: typeof NamedHandRequest.Type
    ): Effect.Effect<typeof HandAnswer.Type, BrainRequestFailed>;
    setHandFolder(
      target: BrainTarget,
      request: typeof SetHandFolderRequest.Type
    ): Effect.Effect<typeof HandFolderAnswer.Type, BrainRequestFailed>;
    clearHandFolder(
      target: BrainTarget,
      request: typeof ClearHandFolderRequest.Type
    ): Effect.Effect<HandFolderCleared, BrainRequestFailed>;
    browseHandFolders(
      target: BrainTarget,
      request: typeof BrowseHandFoldersRequest.Type
    ): Effect.Effect<HandFolderListing, BrainRequestFailed>;
    fetchVapidKey(
      target: BrainTarget
    ): Effect.Effect<VapidKey, BrainRequestFailed>;
    subscribePush(
      target: BrainTarget,
      subscription: PushSubscription
    ): Effect.Effect<PushSubscribed, BrainRequestFailed>;
    unsubscribePush(
      target: BrainTarget
    ): Effect.Effect<PushSubscribed, BrainRequestFailed>;
    submitTurn(
      target: BrainTarget,
      threadId: ThreadId,
      request: TurnRequest
    ): Effect.Effect<AcceptedTurn, BrainRequestFailed | AttachmentsUnavailable>;
    createUploadUrl(
      target: BrainTarget,
      request: UploadUrlRequest
    ): Effect.Effect<UploadUrl, BrainRequestFailed>;
    attachmentStatus(
      target: BrainTarget,
      attachmentId: AttachmentId
    ): Effect.Effect<AttachmentStatus, BrainRequestFailed>;
    mintAssetUrl(
      target: BrainTarget,
      request: AssetUrlRequest
    ): Effect.Effect<AssetUrl, BrainRequestFailed>;
    fetchAsset(
      target: BrainTarget,
      mintedPath: string
    ): Effect.Effect<ImageBytes, BrainRequestFailed>;
    fetchAssetText(
      target: BrainTarget,
      mintedPath: string,
      limitBytes: number
    ): Effect.Effect<TextHead, BrainRequestFailed>;
    fetchTranscriptHistory(
      target: BrainTarget,
      threadId: ThreadId,
      page: HistoryPage
    ): Effect.Effect<TranscriptWindow, BrainRequestFailed>;
    findInThread(
      target: BrainTarget,
      threadId: ThreadId,
      query: string
    ): Effect.Effect<ThreadFindResult, BrainRequestFailed>;
    readFile(
      target: BrainTarget,
      threadId: ThreadId,
      path: string
    ): Effect.Effect<FileRead, BrainRequestFailed>;
    listDirectory(
      target: BrainTarget,
      threadId: ThreadId,
      path: string
    ): Effect.Effect<DirectoryListing, BrainRequestFailed>;
    searchPaths(
      target: BrainTarget,
      scope: CommandScope,
      query: string,
      limit: number
    ): Effect.Effect<PathSearchResult, BrainRequestFailed>;
    searchContents(
      target: BrainTarget,
      threadId: ThreadId,
      request: ContentSearchRequest
    ): Effect.Effect<ContentSearchResult, BrainRequestFailed>;
    searchThreads(
      target: BrainTarget,
      query: string,
      limit: number
    ): Effect.Effect<ThreadSearchResult, BrainRequestFailed>;
    fetchTranscriptImage(
      target: BrainTarget,
      threadId: ThreadId,
      image: TranscriptImageRef
    ): Effect.Effect<ImageBytes, BrainRequestFailed>;
    provideSecret(
      target: BrainTarget,
      threadId: ThreadId,
      approvalId: ApprovalId,
      value: Redacted.Redacted
    ): Effect.Effect<SecretProvided, BrainRequestFailed>;
    fetchChanges(
      target: BrainTarget,
      threadId: ThreadId,
      range: ChangesRange
    ): Effect.Effect<ChangesSummary, BrainRequestFailed>;
    fetchFilePatch(
      target: BrainTarget,
      threadId: ThreadId,
      range: ChangesRange,
      path: string
    ): Effect.Effect<FilePatch, BrainRequestFailed>;
    changeQueued(
      target: BrainTarget,
      threadId: ThreadId,
      submissionId: number,
      change: QueueItemChange
    ): Effect.Effect<QueueChanged, BrainRequestFailed>;
    clearQueue(
      target: BrainTarget,
      threadId: ThreadId
    ): Effect.Effect<QueueCleared, BrainRequestFailed>;
    stopBackgroundCommand(
      target: BrainTarget,
      threadId: ThreadId,
      commandId: number
    ): Effect.Effect<BackgroundCommandStopped, BrainRequestFailed>;
    closeTerminal(
      target: BrainTarget,
      threadId: ThreadId,
      terminalId: number,
      sessionId: string
    ): Effect.Effect<void, BrainRequestFailed>;
    fetchReview(
      target: BrainTarget,
      threadId: ThreadId,
      range: ReviewRange
    ): Effect.Effect<ReviewSummary, BrainRequestFailed>;
    fetchReviewPatch(
      target: BrainTarget,
      threadId: ThreadId,
      range: ReviewRange,
      path: string
    ): Effect.Effect<FilePatch, BrainRequestFailed>;
    fetchCommits(
      target: BrainTarget,
      threadId: ThreadId
    ): Effect.Effect<CommitList, BrainRequestFailed>;
    listThreadTools(
      target: BrainTarget,
      threadId: ThreadId
    ): Effect.Effect<ThreadToolsListing, BrainRequestFailed>;
    readonly slowRequests: Stream.Stream<ReadonlyArray<SlowRequest>>;
  }
>()("cairn/web/queries/BrainHttp") {
  static readonly layerNoDeps = Layer.effect(
    BrainHttp,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const sessions = yield* DeviceSessions;
      const slow = yield* SubscriptionRef.make<ReadonlyArray<SlowRequest>>([]);
      const requestIds = yield* Ref.make(0);

      const watched = <A, E>(
        operation: BrainOperation,
        effect: Effect.Effect<A, E>
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const id = yield* Ref.getAndUpdate(requestIds, (next) => next + 1);
            const startedAt = yield* DateTime.now;

            yield* Effect.addFinalizer(() =>
              SubscriptionRef.update(slow, (current) =>
                current.filter((request) => request.id !== id)
              )
            );
            yield* Effect.sleep(slowAfterOf(operation)).pipe(
              Effect.andThen(
                SubscriptionRef.update(slow, (current) => [
                  ...current,
                  { id, operation, startedAt },
                ])
              ),
              Effect.forkScoped
            );

            return yield* effect;
          })
        );

      const bounded = <A, E>(
        effect: Effect.Effect<A, E>,
        operation: BrainOperation
      ): Effect.Effect<A, E | BrainRequestFailed> =>
        watched(
          operation,
          Option.match(deadlineOf(operation), {
            onNone: (): Effect.Effect<A, E | BrainRequestFailed> => effect,
            onSome: (deadline) =>
              Effect.timeoutOrElse(effect, {
                duration: deadline,
                orElse: () => Effect.fail(failure(operation, "timeout")),
              }),
          })
        );

      const execute = (
        operation: BrainOperation,
        target: BrainTarget,
        request: HttpClientRequest.HttpClientRequest
      ) =>
        sessions
          .client(target, client)
          .execute(request)
          .pipe(
            Effect.mapError(({ reason }) =>
              reason._tag === "TransportError" &&
              reason.cause instanceof DeviceKeyFailed &&
              reason.cause.operation === "missing"
                ? failure(
                    operation,
                    "unauthenticated",
                    Option.none(),
                    Option.some("key_missing"),
                    Option.some(
                      "This browser lost its device key. Pair it again."
                    )
                  )
                : failure(operation, "unreachable")
            )
          );

      const assetResponse = Effect.fnUntraced(function* (
        operation: BrainOperation,
        target: BrainTarget,
        path: string
      ) {
        const response = yield* execute(
          operation,
          target,
          HttpClientRequest.get(urlOf(target, path))
        );

        if (response.status < 200 || response.status >= 300) {
          return yield* failure(
            operation,
            reasonOfStatus(response.status),
            Option.some(response.status)
          );
        }

        return response;
      });

      const fetchImage = Effect.fnUntraced(function* (
        operation: BrainOperation,
        target: BrainTarget,
        path: string
      ) {
        const response = yield* assetResponse(operation, target, path);
        const buffer = yield* response.arrayBuffer.pipe(
          Effect.mapError(() =>
            failure(operation, "malformed", Option.some(response.status))
          )
        );

        return {
          bytes: new Uint8Array(buffer),
          mimeType: Option.getOrElse(
            Option.fromUndefinedOr(response.headers["content-type"]),
            () => "application/octet-stream"
          ),
        } satisfies ImageBytes;
      }, bounded);

      const fetchTextHead = Effect.fnUntraced(function* (
        operation: BrainOperation,
        target: BrainTarget,
        path: string,
        limitBytes: number
      ) {
        const response = yield* assetResponse(operation, target, path);
        const head = yield* response.stream.pipe(
          Stream.scan(() => NO_BYTES, withChunk(limitBytes)),
          Stream.takeUntil((read) => read.truncated),
          Stream.runLast,
          Effect.mapError(() =>
            failure(operation, "malformed", Option.some(response.status))
          )
        );

        return textOfHead(Option.getOrElse(head, () => NO_BYTES));
      }, bounded);

      const refused = Effect.fnUntraced(function* (
        operation: BrainOperation,
        response: HttpClientResponse.HttpClientResponse
      ) {
        const body = yield* response.json.pipe(Effect.option);
        const refusal = Option.flatMap(body, decodeRefusal);

        return yield* failure(
          operation,
          reasonOfStatus(response.status),
          Option.some(response.status),
          Option.map(refusal, (shown) => shown.code),
          Option.flatMap(refusal, (shown) =>
            Option.fromUndefinedOr(shown.message)
          )
        );
      });

      const answered = Effect.fnUntraced(function* <
        S extends Schema.Top & { readonly DecodingServices: never },
      >(
        operation: BrainOperation,
        response: HttpClientResponse.HttpClientResponse,
        success: S
      ) {
        if (response.status < 200 || response.status >= 300) {
          return yield* refused(operation, response);
        }

        return yield* HttpClientResponse.schemaBodyJson(success)(response).pipe(
          Effect.mapError(() =>
            failure(operation, "malformed", Option.some(response.status))
          )
        );
      });

      const call = Effect.fnUntraced(function* <
        S extends Schema.Top & { readonly DecodingServices: never },
      >(
        operation: BrainOperation,
        target: BrainTarget,
        request: HttpClientRequest.HttpClientRequest,
        success: S
      ) {
        const response = yield* execute(operation, target, request);

        return yield* answered(operation, response, success);
      }, bounded);

      const get = <S extends Schema.Top & { readonly DecodingServices: never }>(
        operation: BrainOperation,
        target: BrainTarget,
        path: string,
        success: S
      ) =>
        call(
          operation,
          target,
          authorized(HttpClientRequest.get(urlOf(target, path))),
          success
        );

      const post = Effect.fnUntraced(function* <
        B extends Schema.Top & { readonly EncodingServices: never },
        S extends Schema.Top & { readonly DecodingServices: never },
      >(
        operation: BrainOperation,
        target: BrainTarget,
        path: string,
        body: { readonly schema: B; readonly value: B["Type"] },
        success: S
      ) {
        const request = yield* withBody(
          operation,
          authorized(HttpClientRequest.post(urlOf(target, path))),
          body.schema,
          body.value
        );

        return yield* call(operation, target, request, success);
      });

      const postUnlessHandHeld = Effect.fnUntraced(
        function* <
          B extends Schema.Top & { readonly EncodingServices: never },
          S extends Schema.Top & { readonly DecodingServices: never },
        >(
          operation: BrainOperation,
          target: BrainTarget,
          path: string,
          body: { readonly schema: B; readonly value: B["Type"] },
          success: S
        ) {
          const request = yield* withBody(
            operation,
            authorized(HttpClientRequest.post(urlOf(target, path))),
            body.schema,
            body.value
          );
          const response = yield* execute(operation, target, request);

          if (response.status !== 409) {
            return yield* answered(operation, response, success);
          }

          const held = Option.flatMap(
            yield* response.json.pipe(Effect.option),
            decodeHandHeld
          );

          return yield* Option.isSome(held)
            ? new HandIsHeld(held.value)
            : refused(operation, response);
        },
        (effect, operation) => bounded(effect, operation)
      );

      const postEmpty = <
        S extends Schema.Top & { readonly DecodingServices: never },
      >(
        operation: BrainOperation,
        target: BrainTarget,
        path: string,
        success: S
      ) =>
        call(
          operation,
          target,
          authorized(HttpClientRequest.post(urlOf(target, path))),
          success
        );

      return BrainHttp.of({
        fetchDescriptor: Effect.fn("BrainHttp.fetchDescriptor")((target) =>
          get("fetchDescriptor", target, "/api/auth/descriptor", AuthDescriptor)
        ),
        fetchHealth: Effect.fn("BrainHttp.fetchHealth")((target) =>
          get("fetchHealth", target, "/health", BrainHealth)
        ),
        pairDevice: Effect.fn("BrainHttp.pairDevice")(
          function* (target, request) {
            const url = urlOf(target, "/api/auth/pair");
            const offered = yield* sessions
              .offerKey("POST", url)
              .pipe(
                Effect.mapError(() =>
                  failure(
                    "pairDevice",
                    "refused",
                    Option.none(),
                    Option.some("key_not_created"),
                    Option.some(
                      "This browser could not save and use a device key. Check site storage permissions. The pairing code has not been used."
                    )
                  )
                )
              );
            const plain = authorized(HttpClientRequest.post(url));
            const sent = yield* withBody(
              "pairDevice",
              Option.match(offered, {
                onNone: () => plain,
                onSome: (held) =>
                  HttpClientRequest.setHeader(plain, PROOF_HEADER, held.proof),
              }),
              PairRequest,
              request
            );
            const paired = yield* call(
              "pairDevice",
              { baseUrl: target.baseUrl, token: Option.none() },
              sent,
              PairedDevice
            ).pipe(
              Effect.onError(() =>
                Option.isSome(offered)
                  ? sessions.forget(offered.value.storageId)
                  : Effect.void
              )
            );

            if (Option.isSome(offered) && paired.binding !== "key") {
              yield* sessions.forget(offered.value.storageId);
            }

            if (Option.isSome(offered) && paired.binding === "key") {
              yield* sessions
                .keepKey(paired.deviceId, offered.value)
                .pipe(
                  Effect.mapError(() =>
                    failure(
                      "pairDevice",
                      "refused",
                      Option.none(),
                      Option.some("key_not_kept"),
                      Option.some(
                        "This browser could not keep the device key it paired with. Pair this device again."
                      )
                    )
                  )
                );
            }

            return paired;
          }
        ),
        issuePairingCode: Effect.fn("BrainHttp.issuePairingCode")(
          (target, request) =>
            post(
              "issuePairingCode",
              target,
              "/api/auth/pairing-code",
              { schema: PairingCodeRequest, value: request },
              IssuedCode
            )
        ),
        issueWsTicket: Effect.fn("BrainHttp.issueWsTicket")((target) =>
          postEmpty(
            "issueWsTicket",
            target,
            "/api/auth/ws-ticket",
            IssuedTicket
          )
        ),
        fetchProjectFavicon: Effect.fn("BrainHttp.fetchProjectFavicon")(
          (target, projectId) =>
            fetchImage(
              "fetchProjectFavicon",
              target,
              projectFaviconPath(projectId)
            )
        ),
        whoami: Effect.fn("BrainHttp.whoami")((target) =>
          get("whoami", target, "/api/auth/whoami", WhoAmI)
        ),
        listProviderMethods: Effect.fn("BrainHttp.listProviderMethods")(
          (target) =>
            get(
              "listProviderMethods",
              target,
              "/api/providers/methods",
              ProviderMethods
            )
        ),
        connectProvider: Effect.fn("BrainHttp.connectProvider")(
          (target, request) =>
            post(
              "connectProvider",
              target,
              "/api/providers/connect",
              { schema: ConnectProviderRequest, value: request },
              ConnectedProvider
            )
        ),
        refreshProvider: Effect.fn("BrainHttp.refreshProvider")(
          (target, request) =>
            post(
              "refreshProvider",
              target,
              "/api/providers/refresh",
              { schema: RefreshProviderRequest, value: request },
              ConnectedProvider
            )
        ),
        linkExecutor: Effect.fn("BrainHttp.linkExecutor")((target, request) =>
          post(
            "linkExecutor",
            target,
            "/api/executor/link",
            { schema: ExecutorLinkRequest, value: request },
            ExecutorLinked
          )
        ),
        executorStatus: Effect.fn("BrainHttp.executorStatus")((target) =>
          get("executorStatus", target, "/api/executor/status", ExecutorStatus)
        ),
        listFolders: Effect.fn("BrainHttp.listFolders")((target, folder) =>
          call(
            "listFolders",
            target,
            foldersRequest(target, folder),
            FolderListing
          )
        ),
        listCommands: Effect.fn("BrainHttp.listCommands")((target, scope) =>
          get("listCommands", target, commandsPath(scope), SlashCommandList)
        ),
        cloneRepo: Effect.fn("BrainHttp.cloneRepo")((target, request) =>
          post(
            "cloneRepo",
            target,
            "/api/folders/clone",
            { schema: CloneRepoRequest, value: request },
            NewFolder
          )
        ),
        createRepo: Effect.fn("BrainHttp.createRepo")((target, request) =>
          post(
            "createRepo",
            target,
            "/api/folders/create",
            { schema: CreateRepoRequest, value: request },
            NewFolder
          )
        ),
        linkPeer: Effect.fn("BrainHttp.linkPeer")((target, request) =>
          post(
            "linkPeer",
            target,
            "/api/peers/link",
            { schema: PeerLinkRequest, value: request },
            LinkedPeer
          )
        ),
        discoverHand: Effect.fn("BrainHttp.discoverHand")((target, request) =>
          post(
            "discoverHand",
            target,
            HANDS_DISCOVER_PATH,
            { schema: DiscoverHandRequest, value: request },
            HandDiscovery
          )
        ),
        probeHand: Effect.fn("BrainHttp.probeHand")((target, request) =>
          post(
            "probeHand",
            target,
            HANDS_PROBE_PATH,
            { schema: ProbeHandRequest, value: request },
            HandCheckAnswer
          )
        ),
        registerHand: Effect.fn("BrainHttp.registerHand")((target, request) =>
          post(
            "registerHand",
            target,
            HANDS_REGISTER_PATH,
            { schema: RegisterHandRequest, value: request },
            HandAnswer
          )
        ),
        updateHand: Effect.fn("BrainHttp.updateHand")((target, request) =>
          postUnlessHandHeld(
            "updateHand",
            target,
            HANDS_UPDATE_PATH,
            { schema: UpdateHandRequest, value: request },
            HandAnswer
          )
        ),
        removeHand: Effect.fn("BrainHttp.removeHand")((target, request) =>
          postUnlessHandHeld(
            "removeHand",
            target,
            HANDS_REMOVE_PATH,
            { schema: RemoveHandRequest, value: request },
            HandRemoved
          )
        ),
        checkHand: Effect.fn("BrainHttp.checkHand")((target, request) =>
          post(
            "checkHand",
            target,
            HANDS_CHECK_PATH,
            { schema: NamedHandRequest, value: request },
            HandAnswer
          )
        ),
        setHandFolder: Effect.fn("BrainHttp.setHandFolder")((target, request) =>
          post(
            "setHandFolder",
            target,
            HANDS_SET_FOLDER_PATH,
            { schema: SetHandFolderRequest, value: request },
            HandFolderAnswer
          )
        ),
        clearHandFolder: Effect.fn("BrainHttp.clearHandFolder")(
          (target, request) =>
            post(
              "clearHandFolder",
              target,
              HANDS_CLEAR_FOLDER_PATH,
              { schema: ClearHandFolderRequest, value: request },
              HandFolderCleared
            )
        ),
        browseHandFolders: Effect.fn("BrainHttp.browseHandFolders")(
          (target, request) =>
            post(
              "browseHandFolders",
              target,
              HANDS_BROWSE_FOLDERS_PATH,
              { schema: BrowseHandFoldersRequest, value: request },
              HandFolderListing
            )
        ),
        fetchVapidKey: Effect.fn("BrainHttp.fetchVapidKey")((target) =>
          get("fetchVapidKey", target, "/api/push/vapid", VapidKey)
        ),
        subscribePush: Effect.fn("BrainHttp.subscribePush")(
          (target, subscription) =>
            post(
              "subscribePush",
              target,
              "/api/push/subscribe",
              { schema: PushSubscription, value: subscription },
              PushSubscribed
            )
        ),
        unsubscribePush: Effect.fn("BrainHttp.unsubscribePush")((target) =>
          postEmpty(
            "unsubscribePush",
            target,
            "/api/push/unsubscribe",
            PushSubscribed
          )
        ),
        submitTurn: Effect.fn("BrainHttp.submitTurn")(
          function* (target, threadId, request) {
            const sent = yield* withBody(
              "submitTurn",
              authorized(
                HttpClientRequest.post(
                  urlOf(target, threadPath(threadId, "messages"))
                )
              ),
              TurnRequest,
              request
            );
            const response = yield* execute("submitTurn", target, sent);

            if (response.status !== 409) {
              return yield* answered("submitTurn", response, AcceptedTurn);
            }

            const body = yield* response.json.pipe(Effect.option);
            const unavailable = Option.flatMap(body, decodeAttachmentsRefused);

            if (Option.isSome(unavailable)) {
              return yield* new AttachmentsUnavailable({
                attachments: unavailable.value.attachments,
              });
            }

            const refusal = Option.flatMap(body, decodeRefusal);

            return yield* failure(
              "submitTurn",
              "refused",
              Option.some(response.status),
              Option.map(refusal, (shown) => shown.code),
              Option.flatMap(refusal, (shown) =>
                Option.fromUndefinedOr(shown.message)
              )
            );
          },
          (effect) => bounded(effect, "submitTurn")
        ),
        createUploadUrl: Effect.fn("BrainHttp.createUploadUrl")(
          (target, request) =>
            post(
              "createUploadUrl",
              target,
              "/api/attachments/upload-url",
              { schema: UploadUrlRequest, value: request },
              UploadUrl
            )
        ),
        attachmentStatus: Effect.fn("BrainHttp.attachmentStatus")(
          (target, attachmentId) =>
            get(
              "attachmentStatus",
              target,
              attachmentPath(attachmentId),
              AttachmentStatus
            )
        ),
        mintAssetUrl: Effect.fn("BrainHttp.mintAssetUrl")((target, request) =>
          post(
            "mintAssetUrl",
            target,
            "/api/assets/url",
            { schema: AssetUrlRequest, value: request },
            AssetUrl
          )
        ),
        fetchAsset: Effect.fn("BrainHttp.fetchAsset")((target, mintedPath) =>
          fetchImage("fetchAsset", target, mintedPath)
        ),
        fetchAssetText: Effect.fn("BrainHttp.fetchAssetText")(
          (target, mintedPath, limitBytes) =>
            fetchTextHead("fetchAsset", target, mintedPath, limitBytes)
        ),
        fetchTranscriptImage: Effect.fn("BrainHttp.fetchTranscriptImage")(
          (target, threadId, image) =>
            fetchImage(
              "fetchTranscriptImage",
              target,
              transcriptImagePath(threadId, image)
            )
        ),
        readFile: Effect.fn("BrainHttp.readFile")((target, threadId, path) =>
          get("readFile", target, filePath(threadId, "read", path), FileRead)
        ),
        listDirectory: Effect.fn("BrainHttp.listDirectory")(
          (target, threadId, path) =>
            get(
              "listDirectory",
              target,
              filePath(threadId, "list", path),
              DirectoryListing
            )
        ),
        searchPaths: Effect.fn("BrainHttp.searchPaths")(
          (target, scope, query, limit) =>
            get(
              "searchPaths",
              target,
              pathSearchPath(scope, query, limit),
              PathSearchResult
            )
        ),
        searchContents: Effect.fn("BrainHttp.searchContents")(
          (target, threadId, request) =>
            get(
              "searchContents",
              target,
              contentSearchPath(threadId, request),
              ContentSearchResult
            )
        ),
        searchThreads: Effect.fn("BrainHttp.searchThreads")(
          (target, query, limit) =>
            get(
              "searchThreads",
              target,
              threadSearchPath(query, limit),
              ThreadSearchResult
            )
        ),
        provideSecret: Effect.fn("BrainHttp.provideSecret")(
          (target, threadId, approvalId, value) =>
            post(
              "provideSecret",
              target,
              secretPath(threadId, approvalId),
              { schema: ProvideSecretRequest, value: { value } },
              SecretProvided
            )
        ),
        fetchChanges: Effect.fn("BrainHttp.fetchChanges")(
          (target, threadId, range) =>
            get(
              "fetchChanges",
              target,
              changesPath(threadId, range, Option.none()),
              ChangesSummary
            )
        ),
        fetchFilePatch: Effect.fn("BrainHttp.fetchFilePatch")(
          (target, threadId, range, path) =>
            get(
              "fetchFilePatch",
              target,
              changesPath(threadId, range, Option.some(path)),
              FilePatch
            )
        ),
        changeQueued: Effect.fn("BrainHttp.changeQueued")(
          (target, threadId, submissionId, change) =>
            post(
              "changeQueued",
              target,
              queuePath(threadId, Option.some(submissionId)),
              { schema: QueueItemChange, value: change },
              QueueChanged
            )
        ),
        clearQueue: Effect.fn("BrainHttp.clearQueue")((target, threadId) =>
          post(
            "clearQueue",
            target,
            queuePath(threadId, Option.none()),
            { schema: ClearQueueRequest, value: { action: "remove_all" } },
            QueueCleared
          )
        ),
        closeTerminal: Effect.fn("BrainHttp.closeTerminal")(
          (target, threadId, terminalId, sessionId) =>
            bounded(
              execute(
                "closeTerminal",
                target,
                authorized(
                  HttpClientRequest.delete(
                    urlOf(
                      target,
                      threadPath(
                        threadId,
                        `terminals/${String(terminalId)}?session=${encodeURIComponent(sessionId)}`
                      )
                    )
                  )
                )
              ).pipe(
                Effect.flatMap((response) =>
                  response.status >= 200 && response.status < 300
                    ? Effect.void
                    : refused("closeTerminal", response)
                )
              ),
              "closeTerminal"
            )
        ),
        stopBackgroundCommand: Effect.fn("BrainHttp.stopBackgroundCommand")(
          (target, threadId, commandId) =>
            postEmpty(
              "stopBackgroundCommand",
              target,
              backgroundStopPath(threadId, commandId),
              BackgroundCommandStopped
            )
        ),
        fetchReview: Effect.fn("BrainHttp.fetchReview")(
          (target, threadId, range) =>
            get(
              "fetchReview",
              target,
              reviewPath(threadId, range, Option.none()),
              ReviewSummary
            )
        ),
        fetchReviewPatch: Effect.fn("BrainHttp.fetchReviewPatch")(
          (target, threadId, range, path) =>
            get(
              "fetchReviewPatch",
              target,
              reviewPath(threadId, range, Option.some(path)),
              FilePatch
            )
        ),
        fetchCommits: Effect.fn("BrainHttp.fetchCommits")((target, threadId) =>
          get("fetchCommits", target, commitsPath(threadId), CommitList)
        ),
        listThreadTools: Effect.fn("BrainHttp.listThreadTools")(
          (target, threadId) =>
            get(
              "listThreadTools",
              target,
              threadToolsPath(threadId),
              ThreadToolsListing
            )
        ),
        fetchTranscriptHistory: Effect.fn("BrainHttp.fetchTranscriptHistory")(
          (target, threadId, page) =>
            call(
              "fetchTranscriptHistory",
              target,
              historyRequest(target, threadId, page),
              TranscriptWindow
            )
        ),
        findInThread: Effect.fn("BrainHttp.findInThread")(
          (target, threadId, query) =>
            get(
              "findInThread",
              target,
              threadFindPath(threadId, query),
              ThreadFindResult
            )
        ),
        slowRequests: SubscriptionRef.changes(slow),
      });
    })
  ).pipe(Layer.provideMerge(DeviceSessions.layerNoDeps));

  static readonly layer = BrainHttp.layerNoDeps.pipe(
    Layer.provide(FetchHttpClient.layer)
  );
}
