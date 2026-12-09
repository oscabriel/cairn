import type { ThreadId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, Option, Schema } from "effect";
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
  AuthDescriptor,
  BrainHealth,
  CloneRepoRequest,
  ConnectedProvider,
  ConnectProviderRequest,
  CreateRepoRequest,
  ExecutorLinked,
  ExecutorLinkRequest,
  ExecutorStatus,
  FolderListing,
  IssuedCode,
  IssuedTicket,
  LinkedPeer,
  NewFolder,
  PairedDevice,
  PairingCodeRequest,
  PairRequest,
  PeerLinkRequest,
  ProviderMethods,
  RefreshProviderRequest,
  PushSubscribed,
  PushSubscription,
  Refusal,
  SlashCommandList,
  TurnRequest,
  VapidKey,
  WhoAmI,
} from "./BrainWire.ts";
import type { CommandScope } from "./BrainWire.ts";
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
  "fetchTranscriptImage",
]);

export type BrainOperation = typeof BrainOperation.Type;

export const BrainRequestReason = Schema.Literals([
  "unreachable",
  "unauthenticated",
  "forbidden",
  "refused",
  "malformed",
  "invalid_input",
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

export interface HistoryPage {
  readonly beforeOffset: Option.Option<number>;
  readonly limit: Option.Option<number>;
}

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

export interface TranscriptImageRef {
  readonly entryId: number;
  readonly index: number;
}

export interface TranscriptImage {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mimeType: string;
}

export const transcriptImagePath = (
  threadId: ThreadId,
  image: TranscriptImageRef
): string =>
  threadPath(
    threadId,
    `entries/${String(image.entryId)}/images/${String(image.index)}`
  );

const commandsPath = (scope: CommandScope): string =>
  scope._tag === "Thread"
    ? threadPath(scope.threadId, "commands")
    : `/api/projects/${encodeURIComponent(scope.projectId)}/commands`;

const authorized = (
  request: HttpClientRequest.HttpClientRequest,
  target: BrainTarget
): HttpClientRequest.HttpClientRequest =>
  Option.match(target.token, {
    onNone: () => request,
    onSome: (token) => HttpClientRequest.bearerToken(request, token),
  }).pipe(HttpClientRequest.acceptJson);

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
    HttpClientRequest.get(urlOf(target, threadPath(threadId, "history"))),
    target
  );
  const withOffset = Option.match(page.beforeOffset, {
    onNone: () => base,
    onSome: (offset) =>
      HttpClientRequest.setUrlParam(base, "beforeOffset", String(offset)),
  });

  return HttpClientRequest.setUrlParam(
    withOffset,
    "limit",
    String(Option.getOrElse(page.limit, () => HISTORY_PAGE_LIMIT))
  );
};

const foldersRequest = (target: BrainTarget, folder: Option.Option<string>) => {
  const base = authorized(
    HttpClientRequest.get(urlOf(target, "/api/folders")),
    target
  );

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
    ): Effect.Effect<AcceptedTurn, BrainRequestFailed>;
    fetchTranscriptHistory(
      target: BrainTarget,
      threadId: ThreadId,
      page: HistoryPage
    ): Effect.Effect<TranscriptWindow, BrainRequestFailed>;
    fetchTranscriptImage(
      target: BrainTarget,
      threadId: ThreadId,
      image: TranscriptImageRef
    ): Effect.Effect<TranscriptImage, BrainRequestFailed>;
  }
>()("cairn/web/queries/BrainHttp") {
  static readonly layerNoDeps = Layer.effect(
    BrainHttp,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      const call = Effect.fnUntraced(function* <
        S extends Schema.Top & { readonly DecodingServices: never },
      >(
        operation: BrainOperation,
        request: HttpClientRequest.HttpClientRequest,
        success: S
      ) {
        const response = yield* client
          .execute(request)
          .pipe(Effect.mapError(() => failure(operation, "unreachable")));

        if (response.status < 200 || response.status >= 300) {
          const refusal = yield* HttpClientResponse.schemaBodyJson(Refusal)(
            response
          ).pipe(Effect.option);

          return yield* failure(
            operation,
            reasonOfStatus(response.status),
            Option.some(response.status),
            Option.map(refusal, (body) => body.code),
            Option.flatMap(refusal, (body) =>
              Option.fromUndefinedOr(body.message)
            )
          );
        }

        return yield* HttpClientResponse.schemaBodyJson(success)(response).pipe(
          Effect.mapError(() =>
            failure(operation, "malformed", Option.some(response.status))
          )
        );
      });

      const get = <S extends Schema.Top & { readonly DecodingServices: never }>(
        operation: BrainOperation,
        target: BrainTarget,
        path: string,
        success: S
      ) =>
        call(
          operation,
          authorized(HttpClientRequest.get(urlOf(target, path)), target),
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
          authorized(HttpClientRequest.post(urlOf(target, path)), target),
          body.schema,
          body.value
        );

        return yield* call(operation, request, success);
      });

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
          authorized(HttpClientRequest.post(urlOf(target, path)), target),
          success
        );

      return BrainHttp.of({
        fetchDescriptor: Effect.fn("BrainHttp.fetchDescriptor")((target) =>
          get("fetchDescriptor", target, "/api/auth/descriptor", AuthDescriptor)
        ),
        fetchHealth: Effect.fn("BrainHttp.fetchHealth")((target) =>
          get("fetchHealth", target, "/health", BrainHealth)
        ),
        pairDevice: Effect.fn("BrainHttp.pairDevice")((target, request) =>
          post(
            "pairDevice",
            target,
            "/api/auth/pair",
            { schema: PairRequest, value: request },
            PairedDevice
          )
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
          call("listFolders", foldersRequest(target, folder), FolderListing)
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
          (target, threadId, request) =>
            post(
              "submitTurn",
              target,
              threadPath(threadId, "messages"),
              { schema: TurnRequest, value: request },
              AcceptedTurn
            )
        ),
        fetchTranscriptImage: Effect.fn("BrainHttp.fetchTranscriptImage")(
          function* (target, threadId, image) {
            const request = Option.match(target.token, {
              onNone: () =>
                HttpClientRequest.get(
                  urlOf(target, transcriptImagePath(threadId, image))
                ),
              onSome: (token) =>
                HttpClientRequest.bearerToken(
                  HttpClientRequest.get(
                    urlOf(target, transcriptImagePath(threadId, image))
                  ),
                  token
                ),
            });
            const response = yield* client
              .execute(request)
              .pipe(
                Effect.mapError(() =>
                  failure("fetchTranscriptImage", "unreachable")
                )
              );

            if (response.status < 200 || response.status >= 300) {
              return yield* failure(
                "fetchTranscriptImage",
                reasonOfStatus(response.status),
                Option.some(response.status)
              );
            }

            const buffer = yield* response.arrayBuffer.pipe(
              Effect.mapError(() =>
                failure(
                  "fetchTranscriptImage",
                  "malformed",
                  Option.some(response.status)
                )
              )
            );

            return {
              bytes: new Uint8Array(buffer),
              mimeType: Option.getOrElse(
                Option.fromUndefinedOr(response.headers["content-type"]),
                () => "application/octet-stream"
              ),
            };
          }
        ),
        fetchTranscriptHistory: Effect.fn("BrainHttp.fetchTranscriptHistory")(
          (target, threadId, page) =>
            call(
              "fetchTranscriptHistory",
              historyRequest(target, threadId, page),
              TranscriptWindow
            )
        ),
      });
    })
  );

  static readonly layer = BrainHttp.layerNoDeps.pipe(
    Layer.provide(FetchHttpClient.layer)
  );
}
