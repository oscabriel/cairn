import type { ThingId } from "@earendil-works/pi-roam/v1";
import type {
  MakeProps,
  ThingSettingsProps,
} from "@earendil-works/pi-roam/v1/web";
import {
  ErrorLine,
  PickRow,
  RowList,
  RowNote,
  useAction,
  useMakeState,
  useMessages,
  useOverriddenStart,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";

import { DEFAULT_MODE, PermissionsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { MODE_NAMES } from "./mode-names.ts";
import type { PermissionMode } from "./modes.ts";
import { PERMISSION_MODES } from "./modes.ts";

export const SETTINGS_READ = ["mode"] as const;

const ModeRows = ({
  mode,
  onPick,
  pending,
}: {
  readonly mode: PermissionMode;
  readonly onPick: ((mode: PermissionMode) => void) | undefined;
  readonly pending: boolean;
}) => {
  const { t } = useMessages(messages);

  return (
    <>
      <RowList>
        <PickRow
          data={{ "data-cairn-mode": mode }}
          label={t("mode")}
          onPick={onPick}
          options={PERMISSION_MODES.map((value) => ({
            value,
            label: t(MODE_NAMES[value].name),
          }))}
          pending={pending}
          presentation="dropdown"
          value={mode}
        />
      </RowList>
      <RowNote>{t(MODE_NAMES[mode].note)}</RowNote>
    </>
  );
};

export const ModeSettings = ({
  held,
  readOnly,
}: ThingSettingsProps<typeof PermissionsKind, typeof SETTINGS_READ>) => {
  const edit = readOnly ? undefined : held.can.edit;
  const action = useAction(held);

  return (
    <>
      <ModeRows
        mode={held.data.mode}
        onPick={
          edit === undefined
            ? undefined
            : (to) => {
                void action.run(async (ctx) => edit.setMode({ to }, ctx));
              }
        }
        pending={action.pending}
      />
      <ErrorLine text={action.error} />
    </>
  );
};

type ModeMakeProps = MakeProps<{ readonly mode: PermissionMode }>;

const MakeForm = ({
  blocked,
  onState,
  start,
}: ModeMakeProps & { readonly start: PermissionMode }) => {
  const [mode, setMode] = useState(start);

  useMakeState(onState, () => ({ kind: "ready", input: { mode } }), [mode]);

  return (
    <ModeRows
      mode={mode}
      onPick={blocked ? undefined : setMode}
      pending={false}
    />
  );
};

const FromAbove = ({
  thing,
  ...props
}: ModeMakeProps & { readonly thing: ThingId }) => {
  const { start } = useOverriddenStart(
    PermissionsKind,
    props.workspace,
    thing,
    SETTINGS_READ,
    ({ mode }): PermissionMode => mode,
    DEFAULT_MODE
  );

  return start === undefined ? null : <MakeForm {...props} start={start} />;
};

export const ModeMake = ({ overrides, ...props }: ModeMakeProps) =>
  overrides === undefined ? (
    <MakeForm {...props} start={DEFAULT_MODE} />
  ) : (
    <FromAbove {...props} thing={overrides} />
  );
