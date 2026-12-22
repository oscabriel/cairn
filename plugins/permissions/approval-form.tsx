import { Button, CodeSnippet, Stack, Text } from "@earendil-works/elanor-react";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import { ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";

import type { ToolApprovalInput } from "./contract.ts";
import { messages } from "./messages.ts";

interface Answer {
  allow: boolean;
  remember: boolean;
}

export const ApprovalForm = ({
  input,
  canAnswer,
  pending,
  failed,
  mine,
  answer,
  decline,
}: RequestFormProps<ToolApprovalInput, Answer>) => {
  const { t } = useMessages(messages);

  return (
    <Stack align="stretch" gap="small">
      <Text>{input.tool}</Text>
      <CodeSnippet data-cairn-approval={input.tool}>{input.shown}</CodeSnippet>
      {input.hidden === 0 ? null : <Text>{t("hidden", input.hidden)}</Text>}
      {input.folder === "" ? null : <Text>{t("inFolder", input.folder)}</Text>}
      {mine === undefined || mine === null ? null : (
        <Text>{t(mine.allow ? "allowed" : "declined")}</Text>
      )}
      {canAnswer ? (
        <Stack direction="row" gap="small" wrap="wrap">
          <Button
            data-cairn-allow="once"
            disabled={pending}
            onClick={() => {
              void answer({ allow: true, remember: false });
            }}
          >
            {t("allow")}
          </Button>
          <Button
            data-cairn-allow="session"
            disabled={pending}
            hierarchy="secondary"
            onClick={() => {
              void answer({ allow: true, remember: true });
            }}
          >
            {t("allowSession")}
          </Button>
          <Button
            data-cairn-allow="no"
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
