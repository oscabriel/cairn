import type {
  ConversationDocToken,
  JsonObject,
} from "@earendil-works/pi-durable";
import type { Effect, Layer } from "effect";

import type { AnsweredHook } from "../approvals/ApprovalLedger.ts";
import type { PlacedRepair } from "../BootRepair.ts";
import type { ShutdownHook } from "../Shutdown.ts";
import type { Reactor } from "./Events.ts";
import type { CairnExtension, SteerHook, WakeHoldHook } from "./Extensions.ts";

export interface CairnFeature {
  readonly name: string;
  readonly extensionSources: ReadonlyArray<
    Effect.Effect<CairnExtension, never, unknown>
  >;
  readonly extensionLayer: Layer.Layer<never, unknown, unknown>;
  readonly documents: ReadonlyArray<ConversationDocToken<JsonObject>>;
  readonly answered: ReadonlyArray<Effect.Effect<AnsweredHook, never, unknown>>;
  readonly steer: ReadonlyArray<SteerHook>;
  readonly holdWakes: ReadonlyArray<WakeHoldHook>;
  readonly bootRepairs: ReadonlyArray<PlacedRepair<unknown>>;
  readonly closeHooks: ReadonlyArray<ShutdownHook<unknown>>;
  readonly reactors: ReadonlyArray<Reactor>;
  readonly keptWaits: {
    readonly kinds: ReadonlyArray<string>;
    readonly tools: ReadonlyArray<string>;
  };
  readonly handlers: Layer.Layer<never, unknown, unknown>;
  readonly harnessLayer: Layer.Layer<never, unknown, unknown>;
  readonly appLayer: Layer.Layer<never, unknown, unknown>;
}

export type Registered<
  F extends CairnFeature,
  K extends "extensionSources" | "answered" | "bootRepairs" | "closeHooks",
> = F[K] extends ReadonlyArray<infer A> ? A : never;
