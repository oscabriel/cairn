import { Button } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { idOf } from "@earendil-works/pi-roam/v1";
import {
  CheckIcon,
  ErrorLine,
  inEffectOf,
  Menu,
  PolicyIcon,
  useAction,
  useMakeIn,
  useMessages,
  usePopup,
  useThing,
  useThings,
  useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";

import { DEFAULT_MODE, PermissionsKind } from "./contract.ts";
import { FooterPart } from "./footer-part.tsx";
import { messages } from "./messages.ts";
import { MODE_NAMES } from "./mode-names.ts";
import type { PermissionMode } from "./modes.ts";
import { PERMISSION_MODES } from "./modes.ts";

import styles from "./footer-button.module.css";

const READ = ["mode"] as const;

const MAKES = ["makes"] as const;

const SessionMode = ({ session }: { readonly session: WorkspaceId }) => {
  const { t } = useMessages(messages);
  const popup = usePopup();
  const listed = useThings(session, { kind: PermissionsKind });

  const row =
    listed.kind === "ready"
      ? inEffectOf(listed.rows, PermissionsKind.name)
      : undefined;

  const thing = row === undefined ? undefined : idOf(PermissionsKind, row);
  const hold = useThing(PermissionsKind, session, thing, READ);
  const place = useWorkspace(session, MAKES);
  const makeIn = useMakeIn();
  const action = useAction();

  if (listed.kind !== "ready" || (row !== undefined && hold.kind !== "ready")) {
    return null;
  }

  const mode = hold.kind === "ready" ? hold.held.data.mode : DEFAULT_MODE;
  const here = row !== undefined && row.from === null;
  const edit = here && hold.kind === "ready" ? hold.held.can.edit : undefined;

  const makeable =
    place.kind === "ready" &&
    place.held.data.makes.includes(PermissionsKind.name);

  const makes = makeable && !here;

  const change = (to: PermissionMode) => {
    if (edit !== undefined) {
      void action.run(async (ctx) => edit.setMode({ to }, ctx));
    } else if (makes) {
      void action.run(async (ctx) =>
        makeIn(
          session,
          PermissionsKind,
          { name: t("kindTitle"), input: { mode: to } },
          ctx
        )
      );
    }
  };

  const name = t(MODE_NAMES[mode].name);

  return (
    <>
      <Menu.Root popup={popup}>
        <Menu.Trigger
          render={
            <Button
              aria-label={t("changeMode", name)}
              className={styles.button}
              data-cairn-mode={mode}
              disabled={edit === undefined && !makes}
              hierarchy="tertiary"
              pending={action.pending}
            />
          }
        >
          <PolicyIcon />
          {name}
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="start" sideOffset={4}>
            <Menu.Popup>
              {PERMISSION_MODES.map((value) => (
                <Menu.Item
                  data-cairn-mode-option={value}
                  endAdornment={value === mode ? <CheckIcon /> : undefined}
                  key={value}
                  onClick={() => {
                    if (value !== mode) {
                      change(value);
                    }
                  }}
                >
                  {t(MODE_NAMES[value].name)}
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <ErrorLine text={action.error} />
    </>
  );
};

export const ModeButton = ({ where }: ComposerButtonProps) =>
  where.session === undefined ? null : (
    <FooterPart>
      <SessionMode key={where.workspace} session={where.workspace} />
    </FooterPart>
  );
