import { Schema } from "effect";

import {
  DisplayText,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";

export const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;

export const MAX_OPEN_PORTALS = 6;

export const DEFAULT_PORTAL_TTL_HOURS = 12;

const OpaqueToken = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/u)
);

export const ArtifactId = OpaqueToken.pipe(Schema.brand("ArtifactId"));

export type ArtifactId = typeof ArtifactId.Type;

export const PortalId = OpaqueToken.pipe(Schema.brand("PortalId"));

export type PortalId = typeof PortalId.Type;

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\//u));

export const ArtifactKind = Schema.Literals(["file", "folder"]);

export type ArtifactKind = typeof ArtifactKind.Type;

export const ArtifactRow = Schema.Struct({
  id: ArtifactId,
  threadId: ThreadId,
  projectSlug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  kind: ArtifactKind,
  url: HttpsUrl,
  hash: TrimmedNonEmptyString,
  bytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(MAX_ARTIFACT_BYTES)),
  publishedAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  revokedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type ArtifactRow = typeof ArtifactRow.Type;

export const PortalState = Schema.Literals([
  "opening",
  "open",
  "stopped",
  "removed",
]);

export type PortalState = typeof PortalState.Type;

export const PortalArms = Schema.Literals(["host", "stone"]);

export type PortalArms = typeof PortalArms.Type;

export const PortalStopReason = Schema.Literals([
  "closed",
  "expired",
  "exited",
  "lost",
]);

export type PortalStopReason = typeof PortalStopReason.Type;

export const PortalRow = Schema.Struct({
  id: PortalId,
  threadId: ThreadId,
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,63}$/u)),
  url: HttpsUrl,
  port: Schema.OptionFromNullOr(PositiveInt.check(Schema.isLessThan(65_536))),
  command: DisplayText,
  cwd: TrimmedNonEmptyString,
  state: PortalState,
  arms: PortalArms,
  ttlHours: PositiveInt.check(Schema.isLessThanOrEqualTo(72)),
  openedAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
  stoppedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  stopReason: Schema.OptionFromNullOr(PortalStopReason),
});

export type PortalRow = typeof PortalRow.Type;

export const ReachListInput = Schema.Struct({
  threadId: Schema.OptionFromNullOr(ThreadId),
});

export type ReachListInput = typeof ReachListInput.Type;

export const ReachList = Schema.Struct({
  artifacts: Schema.Array(ArtifactRow),
  portals: Schema.Array(PortalRow),
});

export type ReachList = typeof ReachList.Type;

export const ArtifactRevokeInput = Schema.Struct({
  artifactId: ArtifactId,
});

export type ArtifactRevokeInput = typeof ArtifactRevokeInput.Type;

export const PortalInput = Schema.Struct({
  portalId: PortalId,
});

export type PortalInput = typeof PortalInput.Type;

export const ArtifactDetails = Schema.Struct({
  kind: Schema.Literal("artifact"),
  artifactId: ArtifactId,
  url: HttpsUrl,
  name: TrimmedNonEmptyString,
  changed: Schema.Boolean,
  bytes: NonNegativeInt,
});

export type ArtifactDetails = typeof ArtifactDetails.Type;

export const PortalDetails = Schema.Struct({
  kind: Schema.Literal("portal"),
  portalId: PortalId,
  url: HttpsUrl,
  name: TrimmedNonEmptyString,
  state: PortalState,
});

export type PortalDetails = typeof PortalDetails.Type;
