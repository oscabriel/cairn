import { BRAIN_KEY } from "@cairn/domain/Ids";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import { ProviderAccounts } from "@cairn/harness/providers/ProviderAccounts";
import type { ProviderAccountRecord } from "@cairn/harness/providers/ProviderAccounts";
import { Effect, Layer, Option } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export const ProviderAccountsLive = Layer.effect(
  ProviderAccounts,
  Effect.gen(function* () {
    const access = yield* DomainAccess;

    const connected = access
      .run(
        Effect.gen(function* () {
          const view = yield* SettingsView;

          return yield* view.get(BRAIN_KEY);
        })
      )
      .pipe(
        Effect.map(
          Option.match({
            onNone: (): ReadonlyArray<ProviderAccountRecord> => [],
            onSome: (settings) =>
              settings.providers.flatMap((line) =>
                line.account._tag === "Connected"
                  ? [{ accountId: line.accountId, account: line.account }]
                  : []
              ),
          })
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("could not read connected providers", cause).pipe(
            Effect.as<ReadonlyArray<ProviderAccountRecord>>([])
          )
        )
      );

    return ProviderAccounts.of({ connected });
  })
);
