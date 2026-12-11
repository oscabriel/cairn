import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import { AccountId } from "@cairn/domain/Ids";
import { DisplayText, Title, TrimmedNonEmptyString } from "@cairn/domain/Types";
import type {
  PlanWindow,
  ProviderHealth,
  ProviderKind,
} from "@cairn/domain/Types";
import type { ProviderLine } from "@cairn/domain/views/SettingsView";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import { providerStandingOf } from "../src/rim/ProviderStanding.ts";

const NOW = DateTime.makeUnsafe("2026-12-10T12:00:00Z");

const at = (hours: number) => DateTime.add(NOW, { hours });

const windowOf = (
  id: string,
  resetsAt: Option.Option<DateTime.Utc>
): PlanWindow => ({
  id: TrimmedNonEmptyString.make(id),
  label: DisplayText.make(id),
  used: Option.some(1),
  resetsAt,
  exhausted: true,
});

const accountIdOf = (label: string) =>
  AccountId.make(label.replaceAll(" ", "-"));

interface Setup {
  readonly id: string;
  readonly provider: ProviderKind;
  readonly health?: ProviderHealth;
  readonly planWindows?: ReadonlyArray<PlanWindow>;
}

const connected = (setup: Setup): ProviderLine => {
  const account: ConnectedProvider = {
    _tag: "Connected",
    provider: setup.provider,
    label: Title.make(setup.id),
    authKind: "api",
    source: "vault",
    keyPrefix: Option.none(),
    baseUrl: Option.none(),
    health: setup.health ?? "ok",
    availableModels: [],
    enabledModels: [],
    usageReading: "read",
    planWindows: setup.planWindows ?? [],
    connectedAt: NOW,
    probedAt: Option.some(NOW),
  };

  return { accountId: accountIdOf(setup.id), account };
};

const disconnected = (id: string, provider: ProviderKind): ProviderLine => ({
  accountId: accountIdOf(id),
  account: {
    _tag: "Disconnected",
    provider,
    label: Title.make(id),
    disconnectedAt: NOW,
  },
});

const standingOf = (
  lines: ReadonlyArray<ProviderLine>,
  keyless: ReadonlyArray<string> = []
) => {
  const standing = providerStandingOf(lines, NOW, keyless.map(accountIdOf));

  return {
    open: standing.open.map((entry) => entry.account.label),
    unavailable: standing.unavailable.map(
      (provider) =>
        `${provider.label} ${provider.reason}${Option.match(provider.resetsAt, {
          onNone: () => "",
          onSome: (resetsAt) => ` ${DateTime.formatIso(resetsAt)}`,
        })}`
    ),
  };
};

describe("provider standing", () => {
  it("names a failing, a spent and a keyless account when no other account of its provider can run", () => {
    expect(
      standingOf(
        [
          connected({ id: "Box", provider: "ollama", health: "failing" }),
          connected({
            id: "Go",
            provider: "opencode-go",
            planWindows: [windowOf("weekly", Option.some(at(2)))],
          }),
          connected({ id: "Keyless", provider: "anthropic" }),
          connected({ id: "Desk", provider: "openai-compatible" }),
        ],
        ["Keyless"]
      )
    ).toStrictEqual({
      open: ["Desk"],
      unavailable: [
        "Box failing",
        "Go limited 2026-12-10T14:00:00.000Z",
        "Keyless no_credential",
      ],
    });
  });

  it("names no account of a provider that another of its accounts still serves", () => {
    expect(
      standingOf(
        [
          connected({ id: "Down", provider: "anthropic", health: "failing" }),
          connected({
            id: "Spent",
            provider: "anthropic",
            planWindows: [windowOf("weekly", Option.some(at(2)))],
          }),
          connected({ id: "Keyless", provider: "anthropic" }),
          connected({ id: "Work", provider: "anthropic" }),
        ],
        ["Keyless"]
      )
    ).toStrictEqual({ open: ["Work"], unavailable: [] });
  });

  it("gives the latest reset among the spent windows, and none when one of them has no reset", () => {
    expect(
      standingOf([
        connected({
          id: "Two",
          provider: "opencode-go",
          planWindows: [
            windowOf("daily", Option.some(at(1))),
            windowOf("weekly", Option.some(at(30))),
          ],
        }),
        connected({
          id: "Open-ended",
          provider: "openrouter",
          planWindows: [
            windowOf("daily", Option.some(at(1))),
            windowOf("monthly", Option.none()),
          ],
        }),
      ])
    ).toStrictEqual({
      open: [],
      unavailable: [
        "Two limited 2026-12-11T18:00:00.000Z",
        "Open-ended limited",
      ],
    });
  });

  it("counts a spent window whose reset has passed as open, as the registry does", () => {
    expect(
      standingOf([
        connected({
          id: "Reset",
          provider: "opencode-go",
          planWindows: [windowOf("daily", Option.some(at(-1)))],
        }),
        connected({ id: "Limited", provider: "openrouter", health: "limited" }),
      ])
    ).toStrictEqual({ open: ["Reset", "Limited"], unavailable: [] });
  });

  it("names a disconnected provider once, and not when an account of it is connected", () => {
    expect(
      standingOf([
        disconnected("Old router", "openrouter"),
        disconnected("Older router", "openrouter"),
        disconnected("Old desk", "openai-compatible"),
        connected({ id: "Desk", provider: "openai-compatible" }),
        disconnected("Old box", "ollama"),
        connected({ id: "Box", provider: "ollama", health: "failing" }),
      ])
    ).toStrictEqual({
      open: ["Desk"],
      unavailable: ["Box failing", "Old router not_connected"],
    });
  });
});
