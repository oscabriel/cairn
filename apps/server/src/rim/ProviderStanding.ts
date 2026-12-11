import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import type { AccountId } from "@cairn/domain/Ids";
import type { ProviderKind } from "@cairn/domain/Types";
import type { ProviderLine } from "@cairn/domain/views/SettingsView";
import type {
  ProviderUnavailableReason,
  UnavailableProvider,
} from "@cairn/harness/tools/SubagentTools";
import { Array as Arr, DateTime, Option } from "effect";

export interface ConnectedLine {
  readonly line: ProviderLine;
  readonly account: ConnectedProvider;
}

export interface ProviderStanding {
  readonly open: ReadonlyArray<ConnectedLine>;
  readonly unavailable: ReadonlyArray<UnavailableProvider>;
}

interface Blocked {
  readonly reason: ProviderUnavailableReason;
  readonly resetsAt: Option.Option<DateTime.Utc>;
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
): Option.Option<DateTime.Utc> =>
  Option.flatMap(
    Option.all(spentWindowsOf(account, now).map((window) => window.resetsAt)),
    (resets) =>
      Arr.isReadonlyArrayNonEmpty(resets)
        ? Option.some(Arr.max(resets, DateTime.Order))
        : Option.none()
  );

const blockedOf = (
  account: ConnectedProvider,
  now: DateTime.Utc
): Option.Option<Blocked> => {
  if (account.health === "failing") {
    return Option.some({ reason: "failing", resetsAt: Option.none() });
  }

  return spentWindowsOf(account, now).length > 0
    ? Option.some({ reason: "limited", resetsAt: reopensAt(account, now) })
    : Option.none();
};

const connectedLinesOf = (
  lines: ReadonlyArray<ProviderLine>
): ReadonlyArray<ConnectedLine> =>
  lines.flatMap((line): ReadonlyArray<ConnectedLine> =>
    line.account._tag === "Connected" ? [{ line, account: line.account }] : []
  );

export const unblockedLinesOf = (
  lines: ReadonlyArray<ProviderLine>,
  now: DateTime.Utc
): ReadonlyArray<ConnectedLine> =>
  connectedLinesOf(lines).filter((entry) =>
    Option.isNone(blockedOf(entry.account, now))
  );

const unavailableOf = (
  provider: ProviderKind,
  label: UnavailableProvider["label"],
  blocked: Blocked
): UnavailableProvider => ({ provider, label, ...blocked });

export const providerStandingOf = (
  lines: ReadonlyArray<ProviderLine>,
  now: DateTime.Utc,
  keyless: ReadonlyArray<AccountId>
): ProviderStanding => {
  const connected = connectedLinesOf(lines).map((entry) => ({
    entry,
    blocked: Option.orElse(blockedOf(entry.account, now), () =>
      keyless.includes(entry.line.accountId)
        ? Option.some<Blocked>({
            reason: "no_credential",
            resetsAt: Option.none(),
          })
        : Option.none()
    ),
  }));
  const open = connected.flatMap(({ entry, blocked }) =>
    Option.isNone(blocked) ? [entry] : []
  );
  const servedKinds = new Set(open.map((entry) => entry.account.provider));
  const connectedKinds = new Set(
    connected.map(({ entry }) => entry.account.provider)
  );
  const disconnected = Arr.dedupeWith(
    lines.flatMap(({ account }): ReadonlyArray<UnavailableProvider> =>
      account._tag === "Disconnected" && !connectedKinds.has(account.provider)
        ? [
            unavailableOf(account.provider, account.label, {
              reason: "not_connected",
              resetsAt: Option.none(),
            }),
          ]
        : []
    ),
    (one, other) => one.provider === other.provider
  );

  return {
    open,
    unavailable: [
      ...connected.flatMap(({ entry, blocked }) =>
        servedKinds.has(entry.account.provider)
          ? []
          : Option.toArray(
              Option.map(blocked, (found) =>
                unavailableOf(
                  entry.account.provider,
                  entry.account.label,
                  found
                )
              )
            )
      ),
      ...disconnected,
    ],
  };
};
