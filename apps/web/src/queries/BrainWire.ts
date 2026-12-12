import { MAX_ATTACHMENTS_PER_MESSAGE } from "@cairn/domain/AttachmentLimits";
import { Actor } from "@cairn/domain/Auth";
import {
  AccountId,
  AttachmentId,
  BrainId,
  DeviceId,
  ProjectId,
  ThreadId,
} from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  AttachmentName,
  DevicePlatform,
  HttpUrl,
  MimeType,
  PositiveInt,
  PreparedAttachment,
  ProviderAuthKind,
  ProviderKind,
  Title,
} from "@cairn/domain/Types";
import { Effect, Schema } from "effect";

export const BRAIN_PROTOCOL_VERSION = 1;

export const AuthDescriptor = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  protocolVersion: Schema.Int,
  authMode: Schema.String,
  authModes: Schema.Array(Schema.String),
  pairingEnabled: Schema.Boolean,
  version: Schema.String,
});

export type AuthDescriptor = typeof AuthDescriptor.Type;

export const BrainHealth = Schema.Struct({
  ok: Schema.Boolean,
  brainId: BrainId,
  name: Schema.String,
  version: Schema.String,
  protocolVersion: Schema.Int,
  build: Schema.OptionFromOptionalKey(Schema.String),
  time: Schema.OptionFromOptionalKey(Schema.Finite),
});

export type BrainHealth = typeof BrainHealth.Type;

export const PairRequest = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(32)),
  label: Title,
  platform: Schema.optionalKey(DevicePlatform),
});

export type PairRequest = typeof PairRequest.Type;

export const DeviceBinding = Schema.Literals(["key", "token"]);

export type DeviceBinding = typeof DeviceBinding.Type;

export const PairedAccess = Schema.Literal("full");

export type PairedAccess = typeof PairedAccess.Type;

export const PairedDevice = Schema.Struct({
  deviceId: DeviceId,
  token: Schema.String,
  brainId: BrainId,
  name: Schema.String,
  binding: DeviceBinding.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("token" as const))
  ),
  access: PairedAccess.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("full" as const))
  ),
});

export type PairedDevice = typeof PairedDevice.Type;

export const PairingCodeRequest = Schema.Struct({
  label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  ttlSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 3600 }))
  ),
});

export type PairingCodeRequest = typeof PairingCodeRequest.Type;

export const IssuedCode = Schema.Struct({
  code: Schema.String,
  expiresAt: Schema.DateTimeUtcFromMillis,
  access: PairedAccess.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("full" as const))
  ),
});

export type IssuedCode = typeof IssuedCode.Type;

export const IssuedTicket = Schema.Struct({
  ticket: Schema.String,
  expiresAt: Schema.DateTimeUtcFromMillis,
});

export type IssuedTicket = typeof IssuedTicket.Type;

export const WhoAmI = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  actor: Actor,
});

export type WhoAmI = typeof WhoAmI.Type;

export const AuthPrompt = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(["text", "secret", "url"]),
  optional: Schema.Boolean,
  placeholder: Schema.OptionFromNullOr(Schema.String),
});

export type AuthPrompt = typeof AuthPrompt.Type;

export const ProviderAuthMethod = Schema.Struct({
  id: Schema.String,
  kind: ProviderAuthKind,
  label: Schema.String,
  flow: Schema.Literals(["paste", "auto", "code", "none"]),
  piProviderId: Schema.String,
  prompts: Schema.Array(AuthPrompt),
});

export type ProviderAuthMethod = typeof ProviderAuthMethod.Type;

export const ProviderDescriptor = Schema.Struct({
  kind: ProviderKind,
  label: Schema.String,
  piProviderId: Schema.String,
  credential: Schema.Literals(["required", "optional", "none"]),
  envVars: Schema.Array(Schema.String),
  defaultBaseUrl: Schema.OptionFromNullOr(Schema.String),
  servesTitles: Schema.Boolean,
  methods: Schema.Array(ProviderAuthMethod),
});

export type ProviderDescriptor = typeof ProviderDescriptor.Type;

export const ProviderMethods = Schema.Struct({
  providers: Schema.Array(ProviderDescriptor),
});

export type ProviderMethods = typeof ProviderMethods.Type;

export const ConnectProviderRequest = Schema.Struct({
  provider: ProviderKind,
  apiKey: Schema.String.check(Schema.isMaxLength(8192)),
  label: Schema.optionalKey(Title),
  baseUrl: Schema.optionalKey(HttpUrl),
  probe: Schema.optionalKey(Schema.Boolean),
});

export type ConnectProviderRequest = typeof ConnectProviderRequest.Type;

export const ConnectedProvider = Schema.Struct({
  accountId: AccountId,
  health: Schema.String,
  models: Schema.Array(Schema.String),
  message: Schema.OptionFromNullOr(Schema.String),
});

export const RefreshProviderRequest = Schema.Struct({ accountId: AccountId });

export type RefreshProviderRequest = typeof RefreshProviderRequest.Type;

export type ConnectedProvider = typeof ConnectedProvider.Type;

export const ExecutorLinkRequest = Schema.Struct({
  baseUrl: Schema.String.check(Schema.isMaxLength(2048)),
  accessToken: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8192)
  ),
  refreshToken: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(8192))
  ),
  expiresAt: Schema.optionalKey(Schema.Int),
  clientId: Schema.String.check(Schema.isMaxLength(512)),
});

export type ExecutorLinkRequest = typeof ExecutorLinkRequest.Type;

export const ExecutorLinked = Schema.Struct({
  status: Schema.String,
  toolCount: Schema.OptionFromNullOr(Schema.Int),
});

export type ExecutorLinked = typeof ExecutorLinked.Type;

export const ExecutorStatus = Schema.Struct({
  status: Schema.String,
  toolCount: Schema.OptionFromNullOr(Schema.Int),
  baseUrl: Schema.OptionFromOptionalKey(Schema.String),
});

export type ExecutorStatus = typeof ExecutorStatus.Type;

export const FolderEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  isRepo: Schema.Boolean,
});

export type FolderEntry = typeof FolderEntry.Type;

export const FolderListing = Schema.Struct({
  path: Schema.String,
  parent: Schema.OptionFromNullOr(Schema.String),
  folders: Schema.Array(FolderEntry),
});

export type FolderListing = typeof FolderListing.Type;

export const SlashCommand = Schema.Struct({
  kind: Schema.Literals(["builtin", "template", "skill"]),
  name: Schema.String,
  description: Schema.String,
  argumentHint: Schema.OptionFromNullOr(Schema.String),
});

export type SlashCommand = typeof SlashCommand.Type;

export const SlashCommandList = Schema.Struct({
  commands: Schema.Array(SlashCommand),
});

export type SlashCommandList = typeof SlashCommandList.Type;

export const CommandScope = Schema.Union([
  Schema.TaggedStruct("Thread", { threadId: ThreadId }),
  Schema.TaggedStruct("Project", { projectId: ProjectId }),
]);

export type CommandScope = typeof CommandScope.Type;

export const CloneRepoRequest = Schema.Struct({
  address: Schema.String,
  parent: Schema.String,
});

export type CloneRepoRequest = typeof CloneRepoRequest.Type;

export const CreateRepoRequest = Schema.Struct({
  title: Schema.String,
  parent: Schema.String,
});

export type CreateRepoRequest = typeof CreateRepoRequest.Type;

export const NewFolder = Schema.Struct({ path: Schema.String });

export type NewFolder = typeof NewFolder.Type;

export const PeerLinkRequest = Schema.Struct({
  baseUrl: HttpUrl,
  pairingCode: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  token: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(32), Schema.isMaxLength(256))
  ),
});

export type PeerLinkRequest = typeof PeerLinkRequest.Type;

export const LinkedPeer = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
});

export type LinkedPeer = typeof LinkedPeer.Type;

export const VapidKey = Schema.Struct({ publicKey: Schema.String });

export type VapidKey = typeof VapidKey.Type;

export const PushSubscription = Schema.Struct({
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
  keys: Schema.Struct({
    auth: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    p256dh: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
});

export type PushSubscription = typeof PushSubscription.Type;

export const PushSubscribed = Schema.Struct({ subscribed: Schema.Boolean });

export type PushSubscribed = typeof PushSubscribed.Type;

export const TurnMode = Schema.Literals(["follow_up", "steer"]);

export type TurnMode = typeof TurnMode.Type;

export const TurnRequest = Schema.Struct({
  text: Schema.String,
  attachments: Schema.optionalKey(
    Schema.Array(AttachmentId).check(
      Schema.isMaxLength(MAX_ATTACHMENTS_PER_MESSAGE)
    )
  ),
  requestId: Schema.optionalKey(RequestId),
  mode: Schema.optionalKey(TurnMode),
  continue: Schema.optionalKey(Schema.Literal(true)),
});

export type TurnRequest = typeof TurnRequest.Type;

export const AcceptedTurn = Schema.Struct({
  accepted: Schema.Boolean,
  requestId: RequestId,
});

export type AcceptedTurn = typeof AcceptedTurn.Type;

export const Refusal = Schema.Struct({
  code: Schema.String,
  message: Schema.optionalKey(Schema.String),
});

export type Refusal = typeof Refusal.Type;

export const UploadUrlRequest = Schema.Struct({
  name: AttachmentName,
  mimeType: MimeType,
  sizeBytes: PositiveInt,
});

export type UploadUrlRequest = typeof UploadUrlRequest.Type;

export const UploadUrl = Schema.Struct({
  attachmentId: AttachmentId,
  uploadPath: Schema.String,
  expiresAt: Schema.Int,
});

export type UploadUrl = typeof UploadUrl.Type;

export const AttachmentStatus = Schema.Struct({
  attachment: PreparedAttachment,
  state: Schema.Literals(["pending", "claimed"]),
  threadId: Schema.OptionFromNullOr(ThreadId),
});

export type AttachmentStatus = typeof AttachmentStatus.Type;

export const AttachmentVariant = Schema.Literals([
  "original",
  "prepared",
  "text",
]);

export type AttachmentVariant = typeof AttachmentVariant.Type;

export const AssetUrlRequest = Schema.Struct({
  resource: Schema.Union([
    Schema.TaggedStruct("Attachment", {
      attachmentId: AttachmentId,
      variant: AttachmentVariant,
    }),
    Schema.TaggedStruct("ThreadFile", {
      threadId: ThreadId,
      path: Schema.String,
    }),
  ]),
  download: Schema.optionalKey(Schema.Boolean),
});

export type AssetUrlRequest = typeof AssetUrlRequest.Type;

export const AssetUrl = Schema.Struct({
  url: Schema.String,
  expiresAt: Schema.Int,
});

export type AssetUrl = typeof AssetUrl.Type;

export const UnavailableAttachment = Schema.Struct({
  attachmentId: AttachmentId,
  reason: Schema.Literals(["missing", "claimed_elsewhere"]),
});

export type UnavailableAttachment = typeof UnavailableAttachment.Type;

export const AttachmentsRefused = Schema.Struct({
  code: Schema.Literal("attachment_unavailable"),
  message: Schema.optionalKey(Schema.String),
  attachments: Schema.Array(UnavailableAttachment),
});

export type AttachmentsRefused = typeof AttachmentsRefused.Type;

export const TextFileKind = Schema.Literals([
  "text",
  "markdown",
  "delimited",
  "html",
]);

export type TextFileKind = typeof TextFileKind.Type;

export const MediaFileKind = Schema.Literals(["image", "pdf"]);

export type MediaFileKind = typeof MediaFileKind.Type;

export const FileRead = Schema.Union([
  Schema.Struct({
    kind: TextFileKind,
    path: Schema.String,
    sizeBytes: Schema.Int,
    truncated: Schema.Boolean,
    content: Schema.String,
  }),
  Schema.Struct({
    kind: MediaFileKind,
    path: Schema.String,
    sizeBytes: Schema.Int,
    mimeType: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("binary"),
    path: Schema.String,
    sizeBytes: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("directory"),
    path: Schema.String,
  }),
]);

export type FileRead = typeof FileRead.Type;

export const PathKind = Schema.Literals(["file", "directory"]);

export type PathKind = typeof PathKind.Type;

export const DirectoryEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  kind: PathKind,
  sizeBytes: Schema.OptionFromNullOr(Schema.Int),
});

export type DirectoryEntry = typeof DirectoryEntry.Type;

export const DirectoryListing = Schema.Struct({
  path: Schema.String,
  parent: Schema.OptionFromNullOr(Schema.String),
  entries: Schema.Array(DirectoryEntry),
  truncated: Schema.Boolean,
});

export type DirectoryListing = typeof DirectoryListing.Type;

export const PathEntry = Schema.Struct({
  path: Schema.String,
  kind: PathKind,
});

export type PathEntry = typeof PathEntry.Type;

export const PathSearchResult = Schema.Struct({
  entries: Schema.Array(PathEntry),
  truncated: Schema.Boolean,
});

export type PathSearchResult = typeof PathSearchResult.Type;
