import { Button, Stack, Text } from "@earendil-works/elanor-react";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import { ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";

import type { GoalAcceptInput } from "./contract.ts";
import { TITLE_CHARS } from "./contract.ts";
import { CriterionRow } from "./criterion-row.tsx";
import { messages } from "./messages.ts";

export const AcceptForm = ({
  input,
  canAnswer,
  pending,
  failed,
  answer,
  decline,
}: RequestFormProps<GoalAcceptInput, { accept: "yes" }>) => {
  const { t } = useMessages(messages);
  const { objective, criteria } = input.proposal;

  return (
    <Stack align="stretch" data-cairn-goal="proposal" gap="medium">
      {objective.length > TITLE_CHARS ? <Text>{objective}</Text> : null}
      {criteria.map(({ id, text, judge }) => (
        <CriterionRow judge={judge} key={id} text={text} />
      ))}
      {input.replaces ? <Text>{t("replaces")}</Text> : null}
      {canAnswer ? (
        <Stack direction="row" gap="small" wrap="wrap">
          <Button
            data-cairn-goal="accept"
            disabled={pending}
            onClick={() => {
              void answer({ accept: "yes" });
            }}
          >
            {t("accept")}
          </Button>
          <Button
            data-cairn-goal="decline"
            disabled={pending}
            hierarchy="tertiary"
            onClick={() => {
              void decline();
            }}
          >
            {t("decline")}
          </Button>
        </Stack>
      ) : null}
      <ErrorLine text={failed ? t("failed") : undefined} />
    </Stack>
  );
};
