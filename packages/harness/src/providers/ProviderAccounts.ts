import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import type { AccountId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, Ref } from "effect";

export interface ProviderAccountRecord {
  readonly accountId: AccountId;
  readonly account: ConnectedProvider;
}

export class ProviderAccounts extends Context.Service<
  ProviderAccounts,
  {
    readonly connected: Effect.Effect<ReadonlyArray<ProviderAccountRecord>>;
  }
>()("cairn/harness/providers/ProviderAccounts") {
  static readonly layerStatic = (
    records: ReadonlyArray<ProviderAccountRecord>
  ) =>
    Layer.succeed(
      ProviderAccounts,
      ProviderAccounts.of({ connected: Effect.succeed(records) })
    );

  static readonly layerRef = (
    ref: Ref.Ref<ReadonlyArray<ProviderAccountRecord>>
  ) =>
    Layer.succeed(
      ProviderAccounts,
      ProviderAccounts.of({ connected: Ref.get(ref) })
    );
}
