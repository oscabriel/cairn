import {
  ErrorLine,
  InputRow,
  RowList,
  RowNote,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";

import { parsedDollars, parsedTokens } from "./amounts.ts";
import type { Limits } from "./line.ts";
import { messages } from "./messages.ts";

const textOf = (limit: number | null): string =>
  limit === null ? "" : String(limit);

export interface LimitDraft {
  readonly dollars: string;
  readonly tokens: string;
}

export const draftOf = ({ dollars, tokens }: Limits): LimitDraft => ({
  dollars: textOf(dollars),
  tokens: textOf(tokens),
});

export const limitsIn = (draft: LimitDraft): Limits | undefined => {
  const dollars = parsedDollars(draft.dollars);
  const tokens = parsedTokens(draft.tokens);

  return dollars === undefined || tokens === undefined
    ? undefined
    : { dollars, tokens };
};

export const useLimitDraft = (limits: Limits) => {
  const [draft, setDraft] = useState<LimitDraft>();

  return {
    changed: draft !== undefined,
    shown: draft ?? draftOf(limits),
    setDraft,
  };
};

export const LimitFields = ({
  draft,
  onChange,
  onSubmit,
}: {
  readonly draft: LimitDraft;
  readonly onChange: (draft: LimitDraft) => void;
  readonly onSubmit?: () => void;
}) => {
  const { t } = useMessages(messages);

  return (
    <>
      <RowList>
        <InputRow
          data={{ "data-cairn-budget": "dollars" }}
          label={t("dollars")}
          onChange={(dollars) => {
            onChange({ ...draft, dollars });
          }}
          onSubmit={onSubmit}
          placeholder={t("noLimit")}
          value={draft.dollars}
        />
        <InputRow
          data={{ "data-cairn-budget": "tokens" }}
          label={t("tokens")}
          onChange={(tokens) => {
            onChange({ ...draft, tokens });
          }}
          onSubmit={onSubmit}
          placeholder={t("noLimit")}
          value={draft.tokens}
        />
      </RowList>
      <ErrorLine
        text={
          parsedDollars(draft.dollars) === undefined
            ? t("badDollars")
            : undefined
        }
      />
      <ErrorLine
        text={
          parsedTokens(draft.tokens) === undefined ? t("badTokens") : undefined
        }
      />
      <RowNote>{t("note")}</RowNote>
    </>
  );
};
