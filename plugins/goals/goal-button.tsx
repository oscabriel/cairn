import { Button, Stack, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  RowSheet,
  TaskAltIcon,
  useAction,
  useHeld,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";

import type { Goal } from "./contract.ts";
import { isGoalMet, metCount, SessionGoal } from "./contract.ts";
import { CriterionRow, StateBadge } from "./criterion-row.tsx";
import { FooterPart } from "./footer-part.tsx";
import { messages } from "./messages.ts";

import styles from "./footer-button.module.css";

const READ = ["goal"] as const;

const useGoal = (session: SessionId) => useHeld(SessionGoal, { session }, READ);

const statusOf = (goal: Goal) => {
  if (goal.paused) {
    return "paused";
  }

  return isGoalMet(goal) ? "allMet" : "active";
};

const GoalPanel = ({
  session,
  goal,
}: {
  readonly session: SessionId;
  readonly goal: Goal;
}) => {
  const { t } = useMessages(messages);
  const hold = useGoal(session);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const send = held?.can.send;
  const action = useAction(held);

  return (
    <Stack align="stretch" gap="medium">
      <Text>{goal.objective}</Text>
      {goal.criteria.map(({ id, text, judge, verdict }) => (
        <CriterionRow
          judge={judge}
          key={id}
          state={<StateBadge met={verdict?.met} />}
          text={text}
        >
          {verdict === null || verdict.evidence === "" ? null : (
            <Text style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {verdict.evidence}
            </Text>
          )}
          {judge.kind === "user" && send !== undefined ? (
            <Stack direction="row" gap="small">
              {([true, false] as const).map((met) => (
                <Button
                  aria-pressed={verdict?.met === met}
                  data-cairn-mark={met ? "met" : "unmet"}
                  disabled={action.pending}
                  hierarchy={verdict?.met === met ? "primary" : "secondary"}
                  key={String(met)}
                  onClick={() => {
                    void action.run(async (ctx) =>
                      send.mark({ goal: goal.id, criterion: id, met }, ctx)
                    );
                  }}
                >
                  {met ? t("markMet") : t("markUnmet")}
                </Button>
              ))}
            </Stack>
          ) : null}
        </CriterionRow>
      ))}
      {send === undefined ? null : (
        <Stack direction="row" gap="small" wrap="wrap">
          <Button
            data-cairn-goal="pause"
            disabled={action.pending}
            hierarchy="secondary"
            onClick={() => {
              void action.run(async (ctx) =>
                send.setPaused({ paused: !goal.paused }, ctx)
              );
            }}
          >
            {goal.paused ? t("resume") : t("pause")}
          </Button>
          <Button
            data-cairn-goal="clear"
            disabled={action.pending}
            hierarchy="tertiary"
            onClick={() => {
              void action.run(async (ctx) => send.clear({}, ctx));
            }}
          >
            {t("clear")}
          </Button>
        </Stack>
      )}
      <ErrorLine text={action.error} />
    </Stack>
  );
};

const SessionGoalButton = ({ session }: { readonly session: SessionId }) => {
  const { t } = useMessages(messages);
  const hold = useGoal(session);
  const [open, setOpen] = useState(false);
  const goal = hold.kind === "ready" ? hold.held.data.goal : null;

  if (goal === null) {
    return null;
  }

  return (
    <>
      <Button
        className={styles.button}
        data-cairn-goal="open"
        hierarchy="tertiary"
        onClick={() => {
          setOpen(true);
        }}
      >
        <TaskAltIcon />
        {t("progress", metCount(goal), goal.criteria.length)}
      </Button>
      {open ? (
        <RowSheet
          data={{ "data-cairn-goal": "panel" }}
          Icon={TaskAltIcon}
          line={t(statusOf(goal))}
          onClose={() => {
            setOpen(false);
          }}
          title={t("progress", metCount(goal), goal.criteria.length)}
        >
          {() => <GoalPanel goal={goal} session={session} />}
        </RowSheet>
      ) : null}
    </>
  );
};

export const GoalButton = ({ where }: ComposerButtonProps) =>
  where.session === undefined ? null : (
    <FooterPart>
      <SessionGoalButton
        key={where.workspace}
        session={sessionOf(where.workspace)}
      />
    </FooterPart>
  );
