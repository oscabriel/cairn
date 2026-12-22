import { Stack, Text } from "@earendil-works/elanor-react";
import type { ThingSettingsProps } from "@earendil-works/pi-roam/v1/web";
import {
  ActionRow,
  ErrorLine,
  RefreshIcon,
  RowList,
  useAction,
  useMessages,
  useWatch,
  ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { ModelsRow } from "@earendil-works/pi-roam/v1/web/providers";

import type {
  ClaudeAccountState,
  ClaudeProviderKind,
  PlanWindow,
} from "./contract.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["info", "models"] as const;

export const STATUS_READ = ["info"] as const;

export const ClaudeStatus = ({
  held,
}: ThingSettingsProps<typeof ClaudeProviderKind, typeof STATUS_READ>) => {
  const { t } = useMessages(messages);
  const account = useWatch(held.can.plan?.account);

  if (held.data.info.status === "signInAgain") {
    return <Text data-cairn-claude="signedOut">{t("signedOut")}</Text>;
  }

  if (account?.state === "limited") {
    return <Text data-cairn-claude="limited">{t("limited")}</Text>;
  }

  return (
    <Text data-cairn-claude="signedIn">
      {account === undefined || account.plan === ""
        ? t("signedIn")
        : t("signedInPlan", account.plan)}
    </Text>
  );
};

const WindowRow = ({ window }: { readonly window: PlanWindow }) => {
  const { t } = useMessages(messages);

  return (
    <ValueRow
      label={window.label}
      value={
        window.resetsAt === null
          ? t("used", window.usedPercent)
          : t("usedUntil", window.usedPercent, window.resetsAt)
      }
    />
  );
};

const AccountRows = ({
  account,
  check,
  pending,
}: {
  readonly account: ClaudeAccountState;
  readonly check: (() => void) | undefined;
  readonly pending: boolean;
}) => {
  const { t } = useMessages(messages);

  return (
    <>
      <ValueRow
        label={t("plan")}
        value={account.plan === "" ? t("planUnknown") : account.plan}
      />
      {account.windows.map((window) => (
        <WindowRow key={window.label} window={window} />
      ))}
      <ValueRow
        label={t("lastChecked")}
        value={
          account.checkedAt === null
            ? t("notChecked")
            : t("at", account.checkedAt)
        }
      />
      {check === undefined ? null : (
        <ActionRow
          Icon={RefreshIcon}
          disabled={pending}
          label={t("check")}
          onChoose={check}
        />
      )}
    </>
  );
};

export const ClaudeSettings = ({
  held,
  readOnly,
}: ThingSettingsProps<typeof ClaudeProviderKind, typeof SETTINGS_READ>) => {
  const { t } = useMessages(messages);
  const { info, models } = held.data;
  const access = held.can.plan;
  const account = useWatch(access?.account);
  const checking = useAction(access);

  const check =
    readOnly || access === undefined
      ? undefined
      : () => {
          void checking.run(async (ctx) => access.checkAccount({}, ctx));
        };

  return (
    <Stack align="stretch" gap="small">
      {info.status === "signInAgain" ? <Text>{t("signIn")}</Text> : null}
      <RowList>
        <ModelsRow models={models.rows} providerName={info.providerName} />
        {account === undefined ? null : (
          <AccountRows
            account={account}
            check={check}
            pending={checking.pending}
          />
        )}
      </RowList>
      <ErrorLine text={checking.error} />
    </Stack>
  );
};
