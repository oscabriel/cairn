import { Chip, CodeSnippet, Stack, Text } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";

import { commandText } from "./command-text.ts";
import type { Judge } from "./contract.ts";
import { messages } from "./messages.ts";

const WHO = {
  user: "byUser",
  model: "byModel",
  command: "byCommand",
} as const satisfies Record<Judge["kind"], string>;

export const CriterionRow = ({
  text,
  judge,
  state,
  children,
}: {
  readonly text: string;
  readonly judge: Judge;
  readonly state?: ReactNode;
  readonly children?: ReactNode;
}) => {
  const { t } = useMessages(messages);

  return (
    <Stack align="stretch" gap="xSmall">
      <Stack align="center" direction="row" gap="small" wrap="wrap">
        <Text>{text}</Text>
        {state}
      </Stack>
      <Text>
        {t(WHO[judge.kind])}
        {judge.kind === "command" ? `. ${t("seconds", judge.seconds)}` : null}
      </Text>
      {judge.kind === "command" ? (
        <CodeSnippet>{commandText(judge.argv)}</CodeSnippet>
      ) : null}
      {judge.kind === "model" ? <Text>{judge.rubric}</Text> : null}
      {children}
    </Stack>
  );
};

export const StateBadge = ({ met }: { readonly met: boolean | undefined }) => {
  const { t } = useMessages(messages);

  if (met === undefined) {
    return (
      <Chip.Root>
        <Chip.Label>{t("open")}</Chip.Label>
      </Chip.Root>
    );
  }

  return (
    <Chip.Root semantic={met ? "positive" : "warning"}>
      <Chip.Label>{met ? t("met") : t("unmet")}</Chip.Label>
    </Chip.Root>
  );
};
