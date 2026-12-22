import { Button, Text } from "@earendil-works/elanor-react";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import type {
  MakeProps,
  ThingSettingsProps,
} from "@earendil-works/pi-roam/v1/web";
import {
  ErrorLine,
  useAction,
  useMakeState,
  useMessages,
  useOverriddenStart,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";

import { dollarsText, tokensText } from "./amounts.ts";
import { BudgetKind } from "./contract.ts";
import {
  draftOf,
  LimitFields,
  limitsIn,
  useLimitDraft,
} from "./limit-fields.tsx";
import type { Limits } from "./line.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["limits"] as const;

const START: Limits = { dollars: 20, tokens: null };

const Shown = ({ limits }: { readonly limits: Limits }) => {
  const { t } = useMessages(messages);

  const parts = [
    limits.dollars === null ? undefined : dollarsText(limits.dollars),
    limits.tokens === null
      ? undefined
      : t("tokensUsed", tokensText(limits.tokens)),
  ].filter((part) => part !== undefined);

  return <Text>{parts.length === 0 ? t("noLimit") : parts.join(", ")}</Text>;
};

export const BudgetSettings = ({
  held,
  readOnly,
}: ThingSettingsProps<typeof BudgetKind, typeof SETTINGS_READ>) => {
  const { t } = useMessages(messages);
  const edit = readOnly ? undefined : held.can.edit;
  const action = useAction(held);
  const { changed, shown, setDraft } = useLimitDraft(held.data.limits);
  const limits = limitsIn(shown);

  if (edit === undefined) {
    return <Shown limits={held.data.limits} />;
  }

  const save = async () => {
    if (!changed || limits === undefined) {
      return;
    }

    const result = await action.run(async (ctx) =>
      edit.setLimits({ ...limits }, ctx)
    );

    if (result.kind === "done") {
      setDraft(undefined);
    }
  };

  return (
    <>
      <LimitFields
        draft={shown}
        onChange={setDraft}
        onSubmit={() => {
          void save();
        }}
      />
      <Button
        data-cairn-budget="save"
        disabled={!changed || limits === undefined}
        onClick={() => {
          void save();
        }}
        pending={action.pending}
      >
        {t("save")}
      </Button>
      <ErrorLine text={action.error} />
    </>
  );
};

type BudgetMakeProps = MakeProps<{
  readonly dollars: number | null;
  readonly tokens: number | null;
}>;

const MakeForm = ({
  onState,
  start,
}: BudgetMakeProps & { readonly start: Limits }) => {
  const { t } = useMessages(messages);
  const [draft, setDraft] = useState(() => draftOf(start));

  useMakeState(onState, () => {
    const limits = limitsIn(draft);

    return limits === undefined
      ? { kind: "missing", line: t("badDollars") }
      : { kind: "ready", input: { ...limits } };
  }, [draft]);

  return <LimitFields draft={draft} onChange={setDraft} />;
};

const FromAbove = ({
  thing,
  ...props
}: BudgetMakeProps & { readonly thing: ThingId }) => {
  const { start } = useOverriddenStart(
    BudgetKind,
    props.workspace,
    thing,
    SETTINGS_READ,
    ({ limits }): Limits => limits,
    START
  );

  return start === undefined ? null : <MakeForm {...props} start={start} />;
};

export const BudgetMake = ({ overrides, ...props }: BudgetMakeProps) =>
  overrides === undefined ? (
    <MakeForm {...props} start={START} />
  ) : (
    <FromAbove {...props} thing={overrides} />
  );
