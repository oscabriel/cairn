import {
  HandFolderCleared,
  HandRemoved,
  BrowseHandFoldersRequest,
  ClearHandFolderRequest,
  DiscoverHandRequest,
  HandAnswer,
  HandCheckAnswer,
  HandDiscovery,
  HandFolderAnswer,
  HandFolderListing,
  NamedHandRequest,
  ProbeHandRequest,
  RegisterHandRequest,
  RemoveHandRequest,
  SetHandFolderRequest,
  UpdateHandRequest,
} from "@cairn/domain/HandRequests";
import { BrainId } from "@cairn/domain/Ids";
import { Effect, Layer, Schema } from "effect";
import { Command } from "effect/ui";

import { BrainAccess, BrainUnavailable } from "./BrainAccess.ts";
import { BrainCallFailed } from "./BrainCommands.ts";
import { BrainHttp, BrainRequestFailed } from "./BrainHttp.ts";
import { HandIsHeld } from "./HandIsHeld.ts";

const HandChangeFailed = Schema.Union([
  BrainRequestFailed,
  BrainUnavailable,
  HandIsHeld,
]);

export class DiscoverHand extends Command.Service<DiscoverHand>()(
  "cairn/web/DiscoverHand",
  {
    args: { brainId: BrainId, request: DiscoverHandRequest },
    success: HandDiscovery,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.discoverHand(target, request)
        );
    })
  );
}

export class ProbeHand extends Command.Service<ProbeHand>()(
  "cairn/web/ProbeHand",
  {
    args: { brainId: BrainId, request: ProbeHandRequest },
    success: HandCheckAnswer,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.probeHand(target, request)
        );
    })
  );
}

export class RegisterHand extends Command.Service<RegisterHand>()(
  "cairn/web/RegisterHand",
  {
    args: { brainId: BrainId, request: RegisterHandRequest },
    success: HandAnswer,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.registerHand(target, request)
        );
    })
  );
}

export class UpdateHand extends Command.Service<UpdateHand>()(
  "cairn/web/UpdateHand",
  {
    args: { brainId: BrainId, request: UpdateHandRequest },
    success: HandAnswer,
    error: HandChangeFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.updateHand(target, request)
        );
    })
  );
}

export class RemoveHand extends Command.Service<RemoveHand>()(
  "cairn/web/RemoveHand",
  {
    args: { brainId: BrainId, request: RemoveHandRequest },
    success: HandRemoved,
    error: HandChangeFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.removeHand(target, request)
        );
    })
  );
}

export class CheckHand extends Command.Service<CheckHand>()(
  "cairn/web/CheckHand",
  {
    args: { brainId: BrainId, request: NamedHandRequest },
    success: HandAnswer,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.checkHand(target, request)
        );
    })
  );
}

export class SetHandFolder extends Command.Service<SetHandFolder>()(
  "cairn/web/SetHandFolder",
  {
    args: { brainId: BrainId, request: SetHandFolderRequest },
    success: HandFolderAnswer,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.setHandFolder(target, request)
        );
    })
  );
}

export class ClearHandFolder extends Command.Service<ClearHandFolder>()(
  "cairn/web/ClearHandFolder",
  {
    args: { brainId: BrainId, request: ClearHandFolderRequest },
    success: HandFolderCleared,
    error: BrainCallFailed,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.clearHandFolder(target, request)
        );
    })
  );
}

export class BrowseHandFolders extends Command.Service<BrowseHandFolders>()(
  "cairn/web/BrowseHandFolders",
  {
    args: { brainId: BrainId, request: BrowseHandFoldersRequest },
    success: HandFolderListing,
    error: BrainCallFailed,
    mode: "switch",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, request }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.browseHandFolders(target, request)
        );
    })
  );
}

export const handCommands = Layer.mergeAll(
  DiscoverHand.layer,
  ProbeHand.layer,
  RegisterHand.layer,
  UpdateHand.layer,
  RemoveHand.layer,
  CheckHand.layer,
  SetHandFolder.layer,
  ClearHandFolder.layer,
  BrowseHandFolders.layer
);
