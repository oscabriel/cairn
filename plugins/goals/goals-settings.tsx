import type { ThingId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type {
  MakeProps,
  ThingSettingsProps,
} from "@earendil-works/pi-roam/v1/web";
import {
  ErrorLine,
  RowHeading,
  RowList,
  RowNote,
  useAction,
  useMakeState,
  useMessages,
  useOverriddenStart,
} from "@earendil-works/pi-roam/v1/web";
import {
  ModelPicker,
  useSessionModels,
} from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";

import { GoalsKind } from "./contract.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["judge"] as const;

const JudgeRows = ({
  workspace,
  judge,
  onPick,
}: {
  readonly workspace: MakeProps<unknown>["workspace"];
  readonly judge: ModelChoice | null;
  readonly onPick: ((judge: ModelChoice | null) => void) | undefined;
}) => {
  const { t } = useMessages(messages);
  const offered = useSessionModels(workspace, "new");

  return (
    <>
      <RowHeading>{t("judge")}</RowHeading>
      <RowList data={{ "data-cairn-judge": "" }}>
        <ModelPicker
          addProvidersAt={workspace}
          models={offered.kind === "ready" ? offered.rows : undefined}
          onChange={onPick}
          onNone={
            onPick === undefined
              ? undefined
              : () => {
                  onPick(null);
                }
          }
          value={judge}
          variant="rows"
        />
      </RowList>
      <RowNote>{t("judgeNote")}</RowNote>
    </>
  );
};

export const GoalsSettings = ({
  held,
  readOnly,
  workspace,
}: ThingSettingsProps<typeof GoalsKind, typeof SETTINGS_READ>) => {
  const edit = readOnly ? undefined : held.can.edit;
  const action = useAction(held);

  return (
    <>
      <JudgeRows
        judge={held.data.judge}
        onPick={
          edit === undefined
            ? undefined
            : (judge) => {
                void action.run(async (ctx) => edit.setJudge({ judge }, ctx));
              }
        }
        workspace={workspace}
      />
      <ErrorLine text={action.error} />
    </>
  );
};

type GoalsMakeProps = MakeProps<{ readonly judge: ModelChoice | null }>;

const MakeForm = ({
  onState,
  start,
  workspace,
}: GoalsMakeProps & { readonly start: ModelChoice | null }) => {
  const [judge, setJudge] = useState(start);

  useMakeState(onState, () => ({ kind: "ready", input: { judge } }), [judge]);

  return <JudgeRows judge={judge} onPick={setJudge} workspace={workspace} />;
};

const FromAbove = ({
  thing,
  ...props
}: GoalsMakeProps & { readonly thing: ThingId }) => {
  const { start } = useOverriddenStart(
    GoalsKind,
    props.workspace,
    thing,
    SETTINGS_READ,
    ({ judge }) => ({ judge }),
    { judge: null }
  );

  return start === undefined ? null : (
    <MakeForm {...props} start={start.judge} />
  );
};

export const GoalsMake = ({ overrides, ...props }: GoalsMakeProps) =>
  overrides === undefined ? (
    <MakeForm {...props} start={null} />
  ) : (
    <FromAbove {...props} thing={overrides} />
  );
