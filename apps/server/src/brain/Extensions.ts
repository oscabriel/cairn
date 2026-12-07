import type {
  ConversationDocToken,
  Extension,
  ConversationId,
  InputSubmissionDraft,
  JsonObject,
  Session,
  Tx,
} from "@earendil-works/pi-durable";
import { Context, Effect, Layer } from "effect";
import type { Option } from "effect";

import type { AnsweredHook } from "../approvals/ApprovalLedger.ts";
import type { DurableCallError } from "./Durable.ts";

export const ExtensionOrder = {
  codingTools: 100,
  cairn: 200,
  skills: 300,
  context: 400,
  codemode: 500,
  executor: 600,
  budgets: 640,
  subagents: 650,
  workflows: 660,
  goals: 670,
  bridgeCwd: 700,
  piTools: 800,
  modelHealth: 850,
  models: 860,
  askUser: 870,
  judge: 900,
  results: 950,
} as const;

export interface CairnExtension {
  readonly order: number;
  readonly extension: Extension;
}

export type SteerHook = (
  session: Pick<Session, "commit" | "snapshot">,
  conversationId: ConversationId,
  input: InputSubmissionDraft
) => Effect.Effect<void, DurableCallError>;

export type WakeHoldHook = (
  tx: Tx,
  conversationId: ConversationId,
  stopped: Option.Option<number>
) => Promise<void>;

export interface FeatureHooks<R> {
  readonly documents: ReadonlyArray<ConversationDocToken<JsonObject>>;
  readonly answered: ReadonlyArray<Effect.Effect<AnsweredHook, never, R>>;
  readonly steer: ReadonlyArray<SteerHook>;
  readonly holdWakes: ReadonlyArray<WakeHoldHook>;
}

export const NO_FEATURE_HOOKS: FeatureHooks<never> = {
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
};

export class Extensions extends Context.Service<
  Extensions,
  {
    readonly installed: ReadonlyArray<Extension>;
    readonly documents: ReadonlyArray<ConversationDocToken<JsonObject>>;
    readonly answered: AnsweredHook;
    readonly steer: (
      ...input: Parameters<SteerHook>
    ) => Effect.Effect<void, DurableCallError>;
    readonly holdWakes: WakeHoldHook;
  }
>()("cairn/server/brain/Extensions") {
  static readonly fromSources = <E, R>(
    sources: ReadonlyArray<Effect.Effect<CairnExtension, E, R>>
  ) => Extensions.fromFeatures(sources, NO_FEATURE_HOOKS);

  static readonly fromFeatures = <E, R, HR>(
    sources: ReadonlyArray<Effect.Effect<CairnExtension, E, R>>,
    hooks: FeatureHooks<HR>
  ) =>
    Layer.effect(
      Extensions,
      Effect.gen(function* () {
        const collected = yield* Effect.all(sources);
        const sorted = collected.toSorted((a, b) => a.order - b.order);
        const answered = yield* Effect.all(hooks.answered);

        const names = new Set<string>();
        const orders = new Set<number>();

        for (const { extension, order } of sorted) {
          if (names.has(extension.name) || orders.has(order)) {
            return yield* Effect.die(
              `The Cairn extension set has two entries for ${extension.name} or order ${order}. Give each extension its own name and key in Extensions.ts.`
            );
          }

          names.add(extension.name);
          orders.add(order);
        }

        return Extensions.of({
          installed: sorted.map(({ extension }) => extension),
          documents: hooks.documents,
          answered: async (tx, conversationId, record) => {
            for (const hook of answered) {
              // oxlint-disable-next-line no-await-in-loop
              await hook(tx, conversationId, record);
            }
          },
          steer: (session, conversationId, input) =>
            Effect.forEach(
              hooks.steer,
              (hook) => hook(session, conversationId, input),
              { discard: true }
            ),
          holdWakes: async (tx, conversationId, stopped) => {
            for (const hook of hooks.holdWakes) {
              // oxlint-disable-next-line no-await-in-loop
              await hook(tx, conversationId, stopped);
            }
          },
        });
      })
    );
}
