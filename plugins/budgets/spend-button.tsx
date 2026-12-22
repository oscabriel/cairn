import { Button } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { idOf, sessionOf } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  inEffectOf,
  Menu,
  MonitoringIcon,
  useAction,
  useHeld,
  useMakeIn,
  useMessages,
  usePopup,
  useThing,
  useThings,
  useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";

import { dollarsText, isTokenLine, tokensText } from "./amounts.ts";
import { BudgetKind, SessionSpend } from "./contract.ts";
import { FooterPart } from "./footer-part.tsx";
import type { Limits, Spent } from "./line.ts";
import {
  isReached,
  isSameLimits,
  NOTHING_SPENT,
  shareSpent,
  WARN_SHARE,
} from "./line.ts";
import { messages } from "./messages.ts";

import styles from "./footer-button.module.css";

const READ = ["limits"] as const;

const MAKES = ["makes"] as const;

const SPEND = ["spend"] as const;

const PRESETS = [5, 20, 100] as const;

const NO_LIMITS: Limits = { dollars: null, tokens: null };

type Standing = "clear" | "near" | "reached";

const standingOf = (spent: Spent, line: Limits): Standing => {
  if (isReached(spent, line)) {
    return "reached";
  }

  return shareSpent(spent, line) >= WARN_SHARE ? "near" : "clear";
};

const useLabel = (spent: Spent, line: Limits): string => {
  const { t } = useMessages(messages);

  return isTokenLine(spent, line)
    ? t(
        "ofLine",
        tokensText(spent.tokens),
        t("tokensUsed", tokensText(line.tokens ?? 0))
      )
    : t("ofLine", dollarsText(spent.dollars), dollarsText(line.dollars ?? 0));
};

const SessionBudget = ({ session }: { readonly session: WorkspaceId }) => {
  const { t } = useMessages(messages);
  const popup = usePopup();
  const listed = useThings(session, { kind: BudgetKind });

  const row =
    listed.kind === "ready"
      ? inEffectOf(listed.rows, BudgetKind.name)
      : undefined;

  const thing = row === undefined ? undefined : idOf(BudgetKind, row);
  const hold = useThing(BudgetKind, session, thing, READ);
  const spending = useHeld(
    SessionSpend,
    { session: sessionOf(session) },
    SPEND
  );
  const place = useWorkspace(session, MAKES);
  const makeIn = useMakeIn();
  const action = useAction();

  const spend = spending.kind === "ready" ? spending.held.data.spend : null;
  const limits = hold.kind === "ready" ? hold.held.data.limits : NO_LIMITS;

  const line =
    spend?.standing && isSameLimits(spend.standing.budget, limits)
      ? spend.standing.line
      : limits;

  const spent = spend?.spent ?? NOTHING_SPENT;
  const label = useLabel(spent, line);

  const here = row !== undefined && row.from === null;
  const edit = here && hold.kind === "ready" ? hold.held.can.edit : undefined;

  const makeable =
    place.kind === "ready" && place.held.data.makes.includes(BudgetKind.name);

  const makes = makeable && !here;

  const change = (to: Limits) => {
    if (edit !== undefined) {
      void action.run(async (ctx) => edit.setLimits({ ...to }, ctx));
    } else if (makes) {
      void action.run(async (ctx) =>
        makeIn(
          session,
          BudgetKind,
          { name: t("kindTitle"), input: { ...to } },
          ctx
        )
      );
    }
  };

  if (line.dollars === null && line.tokens === null) {
    return null;
  }

  return (
    <>
      <Menu.Root popup={popup}>
        <Menu.Trigger
          render={
            <Button
              aria-label={t("spend", label)}
              className={styles.button}
              data-cairn-spend={standingOf(spent, line)}
              disabled={edit === undefined && !makes}
              hierarchy={
                standingOf(spent, line) === "clear" ? "tertiary" : "secondary"
              }
              pending={action.pending}
            />
          }
        >
          <MonitoringIcon />
          {label}
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="start" sideOffset={4}>
            <Menu.Popup>
              {PRESETS.map((dollars) => (
                <Menu.Item
                  data-cairn-limit={dollars}
                  key={dollars}
                  onClick={() => {
                    change({ dollars, tokens: null });
                  }}
                >
                  {t("limitTo", dollarsText(dollars))}
                </Menu.Item>
              ))}
              <Menu.Item
                data-cairn-limit="none"
                onClick={() => {
                  change(NO_LIMITS);
                }}
              >
                {t("removeLimit")}
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <ErrorLine text={action.error} />
    </>
  );
};

export const SpendButton = ({ where }: ComposerButtonProps) =>
  where.session === undefined ? null : (
    <FooterPart>
      <SessionBudget key={where.workspace} session={where.workspace} />
    </FooterPart>
  );
