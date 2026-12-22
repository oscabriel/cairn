import { Button, Stack, TextArea } from "@earendil-works/elanor-react";
import {
  ErrorLine,
  InputRow,
  PickRow,
  RowList,
  RowNote,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";

import { DAYS_FROM_MONDAY, dayName } from "./day-names.ts";
import { messages } from "./messages.ts";
import type { DraftProblem, PlanDraft } from "./plan-draft.ts";

const KINDS = ["daily", "every", "once"] as const;

const DayButtons = ({
  days,
  onChange,
}: {
  readonly days: ReadonlyArray<number>;
  readonly onChange: (days: ReadonlyArray<number>) => void;
}) => {
  const { t } = useMessages(messages);

  return (
    <Stack
      aria-label={t("days")}
      direction="row"
      gap="xSmall"
      role="group"
      wrap="wrap"
    >
      {DAYS_FROM_MONDAY.map((day) => {
        const chosen = days.includes(day);

        return (
          <Button
            aria-label={dayName(day, "long")}
            aria-pressed={chosen}
            data-cairn-day={day}
            hierarchy={chosen ? "primary" : "secondary"}
            key={day}
            onClick={() => {
              onChange(
                chosen ? days.filter((each) => each !== day) : [...days, day]
              );
            }}
          >
            {dayName(day, "short")}
          </Button>
        );
      })}
    </Stack>
  );
};

const TimingFields = ({
  draft,
  onChange,
}: {
  readonly draft: PlanDraft;
  readonly onChange: (draft: PlanDraft) => void;
}) => {
  const { t } = useMessages(messages);

  if (draft.kind === "every") {
    return (
      <InputRow
        data={{ "data-cairn-schedule": "minutes" }}
        label={t("minutes")}
        onChange={(minutes) => {
          onChange({ ...draft, minutes });
        }}
        value={draft.minutes}
      />
    );
  }

  return draft.kind === "once" ? (
    <InputRow
      data={{ "data-cairn-schedule": "at" }}
      label={t("at")}
      onChange={(at) => {
        onChange({ ...draft, at });
      }}
      placeholder="2027-01-31 09:00"
      value={draft.at}
    />
  ) : (
    <InputRow
      data={{ "data-cairn-schedule": "time" }}
      description={draft.timeZone}
      label={t("time")}
      onChange={(time) => {
        onChange({ ...draft, time });
      }}
      placeholder="09:30"
      value={draft.time}
    />
  );
};

export const PlanForm = ({
  draft,
  onChange,
  problem,
}: {
  readonly draft: PlanDraft;
  readonly onChange: (draft: PlanDraft) => void;
  readonly problem: DraftProblem | undefined;
}) => {
  const { t } = useMessages(messages);

  return (
    <Stack align="stretch" gap="small">
      <TextArea
        aria-label={t("prompt")}
        data-cairn-schedule="prompt"
        onChange={(event) => {
          onChange({ ...draft, prompt: event.currentTarget.value });
        }}
        placeholder={t("promptPlaceholder")}
        rows={5}
        value={draft.prompt}
      />
      <RowList>
        <PickRow
          data={{ "data-cairn-schedule": "kind" }}
          label={t("repeats")}
          onPick={(kind) => {
            onChange({ ...draft, kind });
          }}
          options={KINDS.map((value) => ({ value, label: t(value) }))}
          pending={false}
          presentation="dropdown"
          value={draft.kind}
        />
        <TimingFields draft={draft} onChange={onChange} />
      </RowList>
      {draft.kind === "daily" ? (
        <DayButtons
          days={draft.days}
          onChange={(days) => {
            onChange({ ...draft, days });
          }}
        />
      ) : null}
      <ErrorLine
        text={
          problem === undefined || problem === "badPrompt"
            ? undefined
            : t(problem)
        }
      />
      <RowNote>{t("placeNote")}</RowNote>
    </Stack>
  );
};
