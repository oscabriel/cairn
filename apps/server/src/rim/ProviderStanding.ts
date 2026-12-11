import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import type { ProviderLine } from "@cairn/domain/views/SettingsView";
import type { UnavailableProvider } from "@cairn/harness/tools/SubagentTools";
import { DateTime, Option } from "effect";

export interface ConnectedLine {
  readonly line: ProviderLine;
  readonly account: ConnectedProvider;
}

export interface ProviderStanding {
  readonly open: ReadonlyArray<ConnectedLine>;
  readonly unavailable: ReadonlyArray<UnavailableProvider>;
}

const spentWindowsOf = (account: ConnectedProvider, now: DateTime.Utc) =>
  account.planWindows.filter(
    (window) =>
      window.exhausted &&
      Option.match(window.resetsAt, {
        onNone: () => true,
        onSome: (resetsAt) => DateTime.isLessThan(now, resetsAt),
      })
  );

const reopensAt = (
  account: ConnectedProvider,
  now: DateTime.Utc
): Option.Option<DateTime.Utc> => {
  const resets = spentWindowsOf(account, now).map((window) => window.resetsAt);
  let latest = Option.none<DateTime.Utc>();

  for (const reset of resets) {
    if (Option.isNone(reset)) {
      return Option.none();
    }

    latest = Option.some(
      Option.match(latest, {
        onNone: () => reset.value,
        onSome: (known) => DateTime.max(known, reset.value),
      })
    );
  }

  return latest;
};

export const blockedOf = (
  account: ConnectedProvider,
  now: DateTime.Utc
): Option.Option<UnavailableProvider> => {
  const unavailable = (
    reason: UnavailableProvider["reason"],
    resetsAt: Option.Option<DateTime.Utc>
  ): Option.Option<UnavailableProvider> =>
    Option.some({
      provider: account.provider,
      label: account.label,
      reason,
      resetsAt,
    });

  if (account.health === "failing") {
    return unavailable("failing", Option.none());
  }

  return account.health === "limited" || spentWindowsOf(account, now).length > 0
    ? unavailable("limited", reopensAt(account, now))
    : Option.none();
};

export const providerStandingOf = (
  lines: ReadonlyArray<ProviderLine>,
  now: DateTime.Utc
): ProviderStanding => {
  const connected = lines.flatMap((line): ReadonlyArray<ConnectedLine> =>
    line.account._tag === "Connected" ? [{ line, account: line.account }] : []
  );
  const blocked = connected.map((entry) => ({
    entry,
    blocked: blockedOf(entry.account, now),
  }));
  const connectedKinds = new Set(
    connected.map((entry) => entry.account.provider)
  );
  const disconnected = [
    ...new Map(
      lines.flatMap(
        ({ account }): ReadonlyArray<readonly [string, UnavailableProvider]> =>
          account._tag === "Disconnected" &&
          !connectedKinds.has(account.provider)
            ? [
                [
                  account.provider,
                  {
                    provider: account.provider,
                    label: account.label,
                    reason: "not_connected",
                    resetsAt: Option.none(),
                  },
                ],
              ]
            : []
      )
    ).values(),
  ];

  return {
    open: blocked.flatMap(({ entry, blocked: found }) =>
      Option.isNone(found) ? [entry] : []
    ),
    unavailable: [
      ...blocked.flatMap(({ blocked: found }) => Option.toArray(found)),
      ...disconnected,
    ],
  };
};
