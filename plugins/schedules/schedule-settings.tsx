import { Button, Stack } from "@earendil-works/elanor-react";
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import { epochNow, formatTime } from "@earendil-works/pi-roam/v1";
import type {
  MakeProps,
  ThingSettingsProps,
} from "@earendil-works/pi-roam/v1/web";
import {
  ErrorLine,
  RowList,
  SwitchRow,
  useAction,
  useMakeState,
  useMessages,
  ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";

import type { ScheduleKind } from "./contract.ts";
import { DAYS_FROM_MONDAY, dayName } from "./day-names.ts";
import { messages } from "./messages.ts";
import type { PlanDraft, PlanValue } from "./plan-draft.ts";
import { draftOf, newDraft, planIn } from "./plan-draft.ts";
import { PlanForm } from "./plan-form.tsx";

export const SETTINGS_READ = ["plan", "standing"] as const;

const whenText = (at: EpochMs): string =>
  formatTime(at, { dateStyle: "medium", timeStyle: "short" });

const usePlanWords = () => {
  const { t } = useMessages(messages);

  return ({ timing }: PlanValue): string => {
    if (timing.kind === "every") {
      return timing.minutes % 60 === 0
        ? t("everyHours", timing.minutes / 60)
        : t("everyMinutes", timing.minutes);
    }

    if (timing.kind === "once") {
      return t("onceAt", whenText(timing.at));
    }

    return timing.days.length === 7
      ? t("everyDay", timing.time, timing.timeZone)
      : t(
          "onDays",
          DAYS_FROM_MONDAY.filter((day) => timing.days.includes(day))
            .map((day) => dayName(day, "short"))
            .join(", "),
          timing.time,
          timing.timeZone
        );
  };
};

export const ScheduleSettings = ({
  held,
  readOnly,
}: ThingSettingsProps<typeof ScheduleKind, typeof SETTINGS_READ>) => {
  const { t } = useMessages(messages);
  const wordsOf = usePlanWords();
  const { plan, standing } = held.data;
  const edit = readOnly ? undefined : held.can.edit;
  const action = useAction(held);
  const [draft, setDraft] = useState<PlanDraft>();

  const shown = draft ?? draftOf(plan, epochNow());
  const result = planIn(shown, epochNow());
  const { last } = standing;

  const save = async () => {
    if (edit === undefined || draft === undefined || result.kind !== "ready") {
      return;
    }

    const saved = await action.run(async (ctx) =>
      edit.setPlan(result.plan, ctx)
    );

    if (saved.kind === "done") {
      setDraft(undefined);
    }
  };

  return (
    <Stack align="stretch" gap="small">
      <RowList>
        {edit === undefined ? (
          <ValueRow label={t("repeats")} value={wordsOf(plan)} />
        ) : (
          <SwitchRow
            checked={standing.enabled}
            data={{ "data-cairn-schedule": "enabled" }}
            label={t("on")}
            onChange={(enabled) => {
              void action.run(async (ctx) => edit.setEnabled({ enabled }, ctx));
            }}
          />
        )}
        <ValueRow
          data={{ "data-cairn-schedule": "next" }}
          label={t("next")}
          value={standing.due === null ? t("notDue") : whenText(standing.due)}
        />
        {last === null ? null : (
          <ValueRow
            data={{ "data-cairn-schedule": "last" }}
            description={last.why === "" ? undefined : last.why}
            label={t("last")}
            value={t("lastRun", t(last.how), whenText(last.at))}
          />
        )}
      </RowList>
      {edit === undefined ? null : (
        <>
          <PlanForm
            draft={shown}
            onChange={setDraft}
            problem={
              draft === undefined || result.kind === "ready"
                ? undefined
                : result.problem
            }
          />
          <Stack direction="row" gap="small" wrap="wrap">
            <Button
              data-cairn-schedule="save"
              disabled={draft === undefined || result.kind !== "ready"}
              onClick={() => {
                void save();
              }}
              pending={action.pending}
            >
              {t("save")}
            </Button>
            <Button
              data-cairn-schedule="run"
              disabled={action.pending}
              hierarchy="secondary"
              onClick={() => {
                void action.run(async (ctx) => edit.runNow({}, ctx));
              }}
            >
              {t("runNow")}
            </Button>
          </Stack>
        </>
      )}
      <ErrorLine text={action.error} />
    </Stack>
  );
};

export const ScheduleMake = ({ onState }: MakeProps<PlanValue>) => {
  const { t } = useMessages(messages);
  const [draft, setDraft] = useState(() => newDraft(epochNow()));

  const result = planIn(draft, epochNow());
  const problem = result.kind === "problem" ? result.problem : undefined;

  useMakeState(
    onState,
    () =>
      result.kind === "ready"
        ? { kind: "ready", input: result.plan }
        : { kind: "missing", line: t(result.problem) },
    [draft]
  );

  return <PlanForm draft={draft} onChange={setDraft} problem={problem} />;
};
