import type { Extension } from "@earendil-works/pi-durable";
import { Context, Layer, Order, Schema, Array as Arr } from "effect";

export const ExtensionKey = Schema.Literals([
  "codingTools",
  "htmlRender",
  "subagentTools",
  "scheduleTools",
  "secretTools",
  "goalTools",
  "planTools",
  "threadRead",
  "roleGate",
  "approvalGate",
  "codemode",
  "executorTools",
  "context",
  "providerPlace",
]);

export type ExtensionKey = typeof ExtensionKey.Type;

export const EXTENSION_ORDER: ReadonlyArray<ExtensionKey> =
  ExtensionKey.literals;

export interface OrderedExtension {
  readonly key: ExtensionKey;
  readonly extension: Extension;
}

const rankOf = (key: ExtensionKey): number => EXTENSION_ORDER.indexOf(key);

const byRank = Order.mapInput(Order.Number, (each: OrderedExtension) =>
  rankOf(each.key)
);

export const orderExtensions = (
  extensions: ReadonlyArray<OrderedExtension>
): ReadonlyArray<Extension> =>
  Arr.sort(extensions, byRank).map((each) => each.extension);

export class HarnessExtensions extends Context.Service<
  HarnessExtensions,
  { readonly extensions: ReadonlyArray<OrderedExtension> }
>()("cairn/harness/pi/ExtensionOrder/HarnessExtensions") {
  static readonly layerOf = (extensions: ReadonlyArray<OrderedExtension>) =>
    Layer.succeed(HarnessExtensions, HarnessExtensions.of({ extensions }));
}
