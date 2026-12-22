import { AttachmentId, BrainId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { Title } from "@cairn/domain/Types";
import type { DevicePlatform } from "@cairn/domain/Types";
import { AuthDescriptor, IssuedCode } from "@cairn/domain/wire/Access";
import {
  ExecutorLinkRequest,
  ExecutorLinked,
  ExecutorStatus,
} from "@cairn/domain/wire/Executor";
import {
  CloneRepoRequest,
  CreateRepoRequest,
  FolderListing,
  NewFolder,
} from "@cairn/domain/wire/Files";
import { LinkedPeerAnswer, PeerLinkRequest } from "@cairn/domain/wire/Peers";
import {
  ConnectProviderRequest,
  ConnectedProviderAnswer,
  ProviderMethods,
  RefreshProviderRequest,
} from "@cairn/domain/wire/Providers";
import { PushSubscribed } from "@cairn/domain/wire/Push";
import {
  AcceptedTurn,
  QueueChanged,
  QueueCleared,
  QueueItemChange,
  SlashCommandList,
  TurnMode,
} from "@cairn/domain/wire/ThreadRequests";
import { ThreadFindResult } from "@cairn/domain/wire/Transcript";
import {
  Duration,
  Effect,
  Option,
  Redacted,
  Result,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { Command, Query } from "effect/ui";

import {
  BrainCatalog,
  BrainUrl,
  parsePairingUri,
  typedBrainUrlOf,
} from "../domain/BrainCatalog.ts";
import { PushRegistrar, PushUnavailable } from "../domain/PushRegistrar.ts";
import { BrainAccess, BrainUnavailable } from "./BrainAccess.ts";
import {
  AttachmentsUnavailable,
  BrainHttp,
  BrainRequestFailed,
} from "./BrainHttp.ts";
import type { BrainTarget } from "./BrainHttp.ts";
import { CommandScope } from "./CommandScope.ts";
import {
  ConnectionState,
  ConnectionSupervisor,
  isLive,
} from "./ConnectionSupervisor.ts";
import type { BrainConnection } from "./ConnectionSupervisor.ts";
import { DeviceSessions } from "./DeviceSessions.ts";
import { SearchedThreads } from "./SearchedThreads.ts";
import { PageOutcome, TranscriptPaging } from "./TranscriptPaging.ts";

export const LinkProblem = Schema.Literals([
  "not_a_brain_address",
  "not_a_pairing_link",
  "bad_brain_url",
  "missing_code",
  "bad_code",
  "bad_brain_id",
  "unreachable",
  "unauthenticated",
  "forbidden",
  "refused",
  "malformed",
  "invalid_input",
  "timeout",
  "brain_mismatch",
  "catalog",
]);

export type LinkProblem = typeof LinkProblem.Type;

export class BrainLinkFailed extends Schema.TaggedError<BrainLinkFailed>()(
  "BrainLinkFailed",
  { reason: LinkProblem }
) {}

export const BrainProbe = Schema.Struct({
  url: BrainUrl,
  code: Schema.Option(Schema.String),
  expectedBrainId: Schema.Option(BrainId),
  descriptor: AuthDescriptor,
});

export type BrainProbe = typeof BrainProbe.Type;

export const PairedBrain = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  state: ConnectionState,
});

export type PairedBrain = typeof PairedBrain.Type;

export const BrainCallFailed = Schema.Union([
  BrainRequestFailed,
  BrainUnavailable,
]);

export type BrainCallFailed = typeof BrainCallFailed.Type;

export const LOCAL_AUTH_MODE = "local";

const toLinkFailed = (failed: BrainRequestFailed) =>
  new BrainLinkFailed({ reason: failed.reason });

const unauthenticatedTarget = (url: BrainUrl): BrainTarget => ({
  baseUrl: url,
  token: Option.none(),
});

const platformOf = (userAgent: string): DevicePlatform => {
  if (/iPhone|iPod/u.test(userAgent)) {
    return "iphone";
  }

  if (/iPad/u.test(userAgent)) {
    return "tablet";
  }

  return /Android/u.test(userAgent) ? "android" : "desktop";
};

const addressOf = (raw: string) => {
  const trimmed = raw.trim();

  if (trimmed.startsWith("cairn:")) {
    return Result.match(parsePairingUri(trimmed), {
      onFailure: (refused) =>
        Effect.fail(new BrainLinkFailed({ reason: refused.reason })),
      onSuccess: (link) =>
        Effect.succeed({
          url: link.url,
          code: Option.some(link.code),
          expectedBrainId: link.brainId,
        }),
    });
  }

  return Effect.fromOption(
    typedBrainUrlOf(trimmed, {
      secure: globalThis.location.protocol === "https:",
    }),
    () => new BrainLinkFailed({ reason: "not_a_brain_address" })
  ).pipe(
    Effect.map((url) => ({
      url,
      code: Option.none<string>(),
      expectedBrainId: Option.none<BrainId>(),
    }))
  );
};

export class ProbeBrain extends Command.Service<ProbeBrain>()(
  "cairn/web/ProbeBrain",
  {
    args: { address: Schema.String },
    success: BrainProbe,
    error: BrainLinkFailed,
    mode: "switch",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const http = yield* BrainHttp;

      return ({ address }) =>
        Effect.gen(function* () {
          const found = yield* addressOf(address);
          const descriptor = yield* http
            .fetchDescriptor(unauthenticatedTarget(found.url))
            .pipe(Effect.mapError(toLinkFailed));

          if (
            Option.exists(
              found.expectedBrainId,
              (brainId) => brainId !== descriptor.brainId
            )
          ) {
            return yield* new BrainLinkFailed({ reason: "brain_mismatch" });
          }

          return { ...found, descriptor };
        });
    })
  );
}

export class PairBrain extends Command.Service<PairBrain>()(
  "cairn/web/PairBrain",
  {
    args: { url: BrainUrl, code: Schema.String, label: Title },
    success: PairedBrain,
    error: BrainLinkFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const http = yield* BrainHttp;
      const catalog = yield* BrainCatalog;
      const supervisor = yield* ConnectionSupervisor;

      return ({ url, code, label }) =>
        Effect.gen(function* () {
          const target = unauthenticatedTarget(url);
          const descriptor = yield* http
            .fetchDescriptor(target)
            .pipe(Effect.mapError(toLinkFailed));
          const direct =
            code.trim() === "" && descriptor.authMode === LOCAL_AUTH_MODE;
          const paired = direct
            ? Option.none()
            : Option.some(
                yield* http
                  .pairDevice(target, {
                    code: code.trim(),
                    label,
                    platform: platformOf(globalThis.navigator.userAgent),
                  })
                  .pipe(Effect.mapError(toLinkFailed))
              );

          if (
            Option.exists(
              paired,
              (device) => device.brainId !== descriptor.brainId
            )
          ) {
            return yield* new BrainLinkFailed({ reason: "brain_mismatch" });
          }

          const saved = Effect.gen(function* () {
            const entry = yield* catalog.addOrUpdate({
              brainId: descriptor.brainId,
              name: descriptor.name,
              url,
              deviceId: Option.map(paired, (device) => device.deviceId),
              authMode: descriptor.authMode,
              sameOrigin: url === globalThis.location.origin,
            });

            if (Option.isSome(paired)) {
              yield* catalog.setToken(
                descriptor.brainId,
                Redacted.make(paired.value.token)
              );
            }

            yield* catalog.select(descriptor.brainId);

            return entry;
          });
          const entry = yield* saved.pipe(
            Effect.mapError(() => new BrainLinkFailed({ reason: "catalog" }))
          );
          const connection = yield* supervisor.connect(entry);

          return {
            brainId: entry.brainId,
            name: entry.name,
            state: connection.state,
          };
        });
    })
  );
}

export class SelectBrain extends Command.Service<SelectBrain>()(
  "cairn/web/SelectBrain",
  { args: { brainId: BrainId } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const catalog = yield* BrainCatalog;

      return ({ brainId }) =>
        catalog
          .select(brainId)
          .pipe(
            Effect.catchTag("CatalogWriteFailed", (failed) =>
              Effect.logWarning(
                `SelectBrain: the active brain was not saved (${failed.reason}); it stays selected for this visit`
              )
            )
          );
    })
  );
}

export const FORGET_UNSUBSCRIBE_LIMIT = Duration.seconds(3);

export class ForgetBrain extends Command.Service<ForgetBrain>()(
  "cairn/web/ForgetBrain",
  { args: { brainId: BrainId } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const catalog = yield* BrainCatalog;
      const supervisor = yield* ConnectionSupervisor;
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      const unsubscribe = (brainId: BrainId) =>
        access.targetOf(brainId).pipe(
          Effect.flatMap((target) => http.unsubscribePush(target)),
          Effect.timeout(FORGET_UNSUBSCRIBE_LIMIT),
          Effect.catchCause((cause) =>
            Effect.logDebug(
              "ForgetBrain: the brain was not told to stop pushing here; it drops the subscription when a push bounces",
              cause
            )
          )
        );

      const forgetKey = (brainId: BrainId) =>
        Effect.gen(function* () {
          const sessions = yield* Effect.serviceOption(DeviceSessions);
          const deviceId = Option.flatMap(
            yield* catalog.find(brainId),
            (entry) => entry.deviceId
          );

          if (Option.isSome(sessions) && Option.isSome(deviceId)) {
            yield* sessions.value.forget(deviceId.value);
          }
        });

      return ({ brainId }) =>
        Effect.andThen(
          Effect.andThen(
            Effect.andThen(unsubscribe(brainId), forgetKey(brainId)),
            supervisor.disconnect(brainId)
          ),
          catalog
            .remove(brainId)
            .pipe(
              Effect.catchTag("CatalogWriteFailed", (failed) =>
                Effect.logWarning(
                  `ForgetBrain: the brain was disconnected but not removed from storage (${failed.reason}); remove it again`
                )
              )
            )
        );
    })
  );
}

export class ReconnectBrain extends Command.Service<ReconnectBrain>()(
  "cairn/web/ReconnectBrain",
  { args: { brainId: BrainId } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const supervisor = yield* ConnectionSupervisor;

      return ({ brainId }) => supervisor.reconnect(brainId);
    })
  );
}

export class ConnectBrains extends Command.Service<ConnectBrains>()(
  "cairn/web/ConnectBrains",
  {}
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const supervisor = yield* ConnectionSupervisor;

      return () => supervisor.connectAll;
    })
  );
}

const withTarget = <A, E>(
  access: BrainAccess["Service"],
  brainId: BrainId,
  call: (target: BrainTarget) => Effect.Effect<A, E>
) => Effect.flatMap(access.targetOf(brainId), call);

export class ConnectProvider extends Command.Service<ConnectProvider>()(
  "cairn/web/ConnectProvider",
  {
    args: { brainId: BrainId, request: ConnectProviderRequest },
    success: ConnectedProviderAnswer,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        withTarget(access, brainId, (target) =>
          http.connectProvider(target, request)
        );
    })
  );
}

export class RefreshProvider extends Command.Service<RefreshProvider>()(
  "cairn/web/RefreshProvider",
  {
    args: { brainId: BrainId, request: RefreshProviderRequest },
    success: ConnectedProviderAnswer,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        withTarget(access, brainId, (target) =>
          http.refreshProvider(target, request)
        );
    })
  );
}

export class LinkExecutor extends Command.Service<LinkExecutor>()(
  "cairn/web/LinkExecutor",
  {
    args: { brainId: BrainId, request: ExecutorLinkRequest },
    success: ExecutorLinked,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        withTarget(access, brainId, (target) =>
          http.linkExecutor(target, request)
        );
    })
  );
}

export class LinkPeer extends Command.Service<LinkPeer>()(
  "cairn/web/LinkPeer",
  {
    args: { brainId: BrainId, request: PeerLinkRequest },
    success: LinkedPeerAnswer,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        withTarget(access, brainId, (target) => http.linkPeer(target, request));
    })
  );
}

export class BrowseFolders extends Command.Service<BrowseFolders>()(
  "cairn/web/BrowseFolders",
  {
    args: { brainId: BrainId, folder: Schema.Option(Schema.String) },
    success: FolderListing,
    error: BrainCallFailed,
    mode: "switch",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, folder }) =>
        withTarget(access, brainId, (target) =>
          http.listFolders(target, folder)
        );
    })
  );
}

export class CloneRepo extends Command.Service<CloneRepo>()(
  "cairn/web/CloneRepo",
  {
    args: { brainId: BrainId, request: CloneRepoRequest },
    success: NewFolder,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        withTarget(access, brainId, (target) =>
          http.cloneRepo(target, request)
        );
    })
  );
}

export class CreateRepo extends Command.Service<CreateRepo>()(
  "cairn/web/CreateRepo",
  {
    args: { brainId: BrainId, request: CreateRepoRequest },
    success: NewFolder,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        withTarget(access, brainId, (target) =>
          http.createRepo(target, request)
        );
    })
  );
}

export class IssuePairingCode extends Command.Service<IssuePairingCode>()(
  "cairn/web/IssuePairingCode",
  {
    args: { brainId: BrainId, label: Schema.String },
    success: IssuedCode,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, label }) =>
        withTarget(access, brainId, (target) =>
          http.issuePairingCode(
            target,
            label.trim() === "" ? {} : { label: label.trim() }
          )
        );
    })
  );
}

export class SubscribePush extends Command.Service<SubscribePush>()(
  "cairn/web/SubscribePush",
  {
    args: { brainId: BrainId },
    success: PushSubscribed,
    error: Schema.Union([
      BrainRequestFailed,
      BrainUnavailable,
      PushUnavailable,
    ]),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;
      const registrar = yield* PushRegistrar;

      return ({ brainId }) =>
        Effect.gen(function* () {
          const target = yield* access.targetOf(brainId);
          const vapid = yield* http.fetchVapidKey(target);
          const subscription = yield* registrar.subscribe(vapid.publicKey);

          return yield* http.subscribePush(target, subscription);
        });
    })
  );
}

export const SUBMIT_RETRY_BASE = Duration.millis(100);

export const SUBMIT_RETRY_TIMES = 5;

export const SubmitFailed = Schema.Union([
  BrainRequestFailed,
  BrainUnavailable,
  AttachmentsUnavailable,
]);

export type SubmitFailed = typeof SubmitFailed.Type;

const CATCHING_UP_CODES: ReadonlySet<string> = new Set([
  "not_found",
  "thread_not_open",
]);

export const isCatchingUp = (failure: SubmitFailed): boolean =>
  failure._tag === "BrainRequestFailed" &&
  Option.exists(failure.code, (code) => CATCHING_UP_CODES.has(code));

export const SUBMIT_RESENDS = 2;

export const isLostInTransit = (
  failure: SubmitFailed
): failure is BrainRequestFailed =>
  failure._tag === "BrainRequestFailed" && failure.reason === "unreachable";

const stoppedTrying = (connection: BrainConnection): boolean =>
  connection.state === "unauthenticated" ||
  Option.contains(connection.problem, "brain_mismatch");

const liveAgain = (
  supervisor: ConnectionSupervisor["Service"],
  brainId: BrainId
): Effect.Effect<boolean> =>
  supervisor.changes.pipe(
    Stream.map((current) => Option.fromUndefinedOr(current.get(brainId))),
    Stream.dropWhile((connection) => Option.exists(connection, isLive)),
    Stream.filter((connection) =>
      Option.match(connection, {
        onNone: () => true,
        onSome: (found) => isLive(found) || stoppedTrying(found),
      })
    ),
    Stream.runHead,
    Effect.map((seen) => Option.exists(Option.flatten(seen), isLive))
  );

export class SubmitTurn extends Command.Service<SubmitTurn>()(
  "cairn/web/SubmitTurn",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      text: Schema.String,
      attachments: Schema.optionalKey(Schema.Array(AttachmentId)),
      requestId: RequestId,
      mode: Schema.optionalKey(TurnMode),
      continue: Schema.optionalKey(Schema.Literal(true)),
    },
    success: AcceptedTurn,
    error: SubmitFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;
      const supervisor = yield* ConnectionSupervisor;

      const resentAfterLoss = Effect.fnUntraced(function* (
        brainId: BrainId,
        attempt: Effect.Effect<AcceptedTurn, SubmitFailed>
      ): Effect.fn.Return<AcceptedTurn, SubmitFailed> {
        for (let resends = 0; ; resends += 1) {
          const sent = yield* Effect.result(attempt);

          if (Result.isSuccess(sent)) {
            return sent.success;
          }

          if (!isLostInTransit(sent.failure) || resends >= SUBMIT_RESENDS) {
            return yield* sent.failure;
          }

          yield* access.report(brainId, sent.failure);

          if (!(yield* liveAgain(supervisor, brainId))) {
            return yield* sent.failure;
          }
        }
      });

      return (args) =>
        resentAfterLoss(
          args.brainId,
          withTarget(access, args.brainId, (target) =>
            http.submitTurn(target, args.threadId, {
              text: args.text,
              requestId: args.requestId,
              ...(args.attachments === undefined
                ? {}
                : { attachments: args.attachments }),
              ...(args.mode === undefined ? {} : { mode: args.mode }),
              ...(args.continue === undefined
                ? {}
                : { continue: args.continue }),
            })
          ).pipe(
            Effect.retry({
              while: isCatchingUp,
              schedule: Schedule.exponential(SUBMIT_RETRY_BASE),
              times: SUBMIT_RETRY_TIMES,
            })
          )
        );
    })
  );
}

export class ChangeQueuedMessage extends Command.Service<ChangeQueuedMessage>()(
  "cairn/web/ChangeQueuedMessage",
  {
    args: {
      brainId: BrainId,
      threadId: ThreadId,
      submissionId: Schema.Int,
      change: QueueItemChange,
    },
    success: QueueChanged,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, threadId, submissionId, change }) =>
        withTarget(access, brainId, (target) =>
          http.changeQueued(target, threadId, submissionId, change)
        );
    })
  );
}

export class ClearQueue extends Command.Service<ClearQueue>()(
  "cairn/web/ClearQueue",
  {
    args: { brainId: BrainId, threadId: ThreadId },
    success: QueueCleared,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, threadId }) =>
        withTarget(access, brainId, (target) =>
          http.clearQueue(target, threadId)
        );
    })
  );
}

export class LoadEarlierTranscript extends Command.Service<LoadEarlierTranscript>()(
  "cairn/web/LoadEarlierTranscript",
  { args: { brainId: BrainId, threadId: ThreadId }, success: PageOutcome }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const paging = yield* TranscriptPaging;

      return (key) => paging.loadEarlier(key);
    })
  );
}

export class LoadTranscriptThrough extends Command.Service<LoadTranscriptThrough>()(
  "cairn/web/LoadTranscriptThrough",
  {
    args: { brainId: BrainId, threadId: ThreadId, offset: Schema.Finite },
    success: PageOutcome,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const paging = yield* TranscriptPaging;

      return ({ brainId, offset, threadId }) =>
        paging.loadThrough({ brainId, threadId }, offset);
    })
  );
}

export class ThreadFindQuery extends Query.Service<ThreadFindQuery>()(
  "cairn/web/ThreadFindQuery",
  {
    args: { brainId: BrainId, threadId: ThreadId, text: Schema.String },
    success: ThreadFindResult,
    error: BrainCallFailed,
    staleTime: "10 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, text, threadId }) =>
        withTarget(access, brainId, (target) =>
          http.findInThread(target, threadId, text)
        );
    })
  );
}

export class ThreadSearchQuery extends Query.Service<ThreadSearchQuery>()(
  "cairn/web/ThreadSearchQuery",
  {
    args: { brainId: BrainId, text: Schema.String, limit: Schema.Int },
    success: SearchedThreads,
    error: BrainCallFailed,
    staleTime: "10 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, limit, text }) =>
        withTarget(access, brainId, (target) =>
          http
            .searchThreads(target, text, limit)
            .pipe(Effect.map((found) => ({ text, ...found })))
        );
    })
  );
}

export class ProviderMethodsQuery extends Query.Service<ProviderMethodsQuery>()(
  "cairn/web/ProviderMethodsQuery",
  {
    args: { brainId: BrainId },
    success: ProviderMethods,
    error: BrainCallFailed,
    staleTime: "5 minutes",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId }) =>
        withTarget(access, brainId, (target) =>
          http.listProviderMethods(target)
        );
    })
  );
}

export class ExecutorStatusQuery extends Query.Service<ExecutorStatusQuery>()(
  "cairn/web/ExecutorStatusQuery",
  {
    args: { brainId: BrainId },
    success: ExecutorStatus,
    error: BrainCallFailed,
    staleTime: 0,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId }) =>
        withTarget(access, brainId, (target) => http.executorStatus(target));
    })
  );
}

export class SlashCommandsQuery extends Query.Service<SlashCommandsQuery>()(
  "cairn/web/SlashCommandsQuery",
  {
    args: { brainId: BrainId, scope: CommandScope },
    success: SlashCommandList,
    error: BrainCallFailed,
    staleTime: "30 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, scope }) =>
        withTarget(access, brainId, (target) =>
          http.listCommands(target, scope)
        );
    })
  );
}

export const DraftAttachmentCheck = Schema.Struct({
  attachmentId: AttachmentId,
  kept: Schema.Boolean,
});

export type DraftAttachmentCheck = typeof DraftAttachmentCheck.Type;

const keptOf = (
  status: { readonly state: "pending" | "claimed" },
  failed: Option.Option<BrainRequestFailed>
): boolean =>
  Option.match(failed, {
    onNone: () => status.state === "pending",
    onSome: (refused) => !Option.contains(refused.status, 404),
  });

export class VerifyDraftAttachments extends Command.Service<VerifyDraftAttachments>()(
  "cairn/web/VerifyDraftAttachments",
  {
    args: { brainId: BrainId, attachments: Schema.Array(AttachmentId) },
    success: Schema.Array(DraftAttachmentCheck),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, attachments }) =>
        access.targetOf(brainId).pipe(
          Effect.flatMap((target) =>
            Effect.forEach(
              attachments,
              (attachmentId) =>
                http.attachmentStatus(target, attachmentId).pipe(
                  Effect.map((status) => ({
                    attachmentId,
                    kept: keptOf(status, Option.none()),
                  })),
                  Effect.catchTag("BrainRequestFailed", (failed) =>
                    Effect.succeed({
                      attachmentId,
                      kept: keptOf({ state: "pending" }, Option.some(failed)),
                    })
                  )
                ),
              { concurrency: 4 }
            )
          ),
          Effect.catchTag("BrainUnavailable", () =>
            Effect.succeed(
              attachments.map((attachmentId) => ({ attachmentId, kept: true }))
            )
          )
        );
    })
  );
}

export class DownloadAttachment extends Command.Service<DownloadAttachment>()(
  "cairn/web/DownloadAttachment",
  {
    args: { brainId: BrainId, attachmentId: AttachmentId },
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, attachmentId }) =>
        withTarget(access, brainId, (target) =>
          http
            .mintAssetUrl(target, {
              resource: {
                _tag: "Attachment",
                attachmentId,
                variant: "original",
              },
              download: true,
            })
            .pipe(
              Effect.flatMap((minted) =>
                Effect.sync(() => {
                  const anchor = globalThis.document.createElement("a");

                  anchor.href = `${target.baseUrl}${minted.url}`;
                  anchor.rel = "noopener";
                  anchor.click();
                })
              )
            )
        );
    })
  );
}
