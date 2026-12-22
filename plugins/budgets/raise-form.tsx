import { Button, Stack, Text } from "@earendil-works/elanor-react";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import { ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";

import { dollarsText, isTokenLine, tokensText } from "./amounts.ts";
import type { BudgetRaiseInput } from "./contract.ts";
import { messages } from "./messages.ts";

export const RaiseForm = ({
  input,
  canAnswer,
  pending,
  failed,
  answer,
  decline,
}: RequestFormProps<BudgetRaiseInput, { raise: "yes" }>) => {
  const { t } = useMessages(messages);
  const byTokens = isTokenLine(input.spent, input.line);

  const amount = (dollars: number | null, tokens: number | null): string =>
    byTokens
      ? t("tokensUsed", tokensText(tokens ?? 0))
      : dollarsText(dollars ?? 0);

  return (
    <Stack align="stretch" gap="small">
      <Text>
        {t(
          "spentOf",
          amount(input.spent.dollars, input.spent.tokens),
          amount(input.line.dollars, input.line.tokens)
        )}
      </Text>
      {canAnswer ? (
        <Stack direction="row" gap="small" wrap="wrap">
          <Button
            data-cairn-raise="yes"
            disabled={pending}
            onClick={() => {
              void answer({ raise: "yes" });
            }}
          >
            {t(
              "raiseTo",
              amount(input.proposed.dollars, input.proposed.tokens)
            )}
          </Button>
          <Button
            data-cairn-raise="no"
            disabled={pending}
            hierarchy="tertiary"
            onClick={() => {
              void decline();
            }}
          >
            {t("stop")}
          </Button>
        </Stack>
      ) : null}
      <ErrorLine text={failed ? t("failed") : undefined} />
    </Stack>
  );
};
