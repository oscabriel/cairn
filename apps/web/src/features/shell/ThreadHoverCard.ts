import type { ThreadRow } from "@cairn/domain/views/ShellSidebarView";
import { DateTime, Option } from "effect";
import type { Html } from "effect/ui/html";

import { TYPE, WEIGHT_MEDIUM } from "../../kit/Classes.ts";
import { Icon, ProviderMark } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { TONE_TEXT } from "../../kit/Tone.ts";
import { rowStandingOf, spentText, titleOr } from "../Describe.ts";
import { handRunLines, standingStatus } from "../HandStanding.ts";
import { folderTail, placeText, withFolder } from "../machines/MachinePlace.ts";
import type { MachinePlace } from "../machines/MachinePlace.ts";
import { parseModelSpec } from "../models/ModelSpecDisplay.ts";
import { formatFullTimestamp } from "../thread/TimeFormat.ts";

const MINUTE_MS = 60_000;

const HOUR_MS = 60 * MINUTE_MS;

const DAY_MS = 24 * HOUR_MS;

export const HOVER_CARD_DELAY_MS = 600;

export const HOVER_CARD_CLASS =
  "flex w-max max-w-80 min-w-48 flex-col gap-(--space-2) rounded-(--radius-medium) bg-surface-overlay px-(--space-3) py-(--space-2) text-ink-1 shadow-(--elevation-3) outline-none origin-(--transform-origin) transition-[opacity,transform] duration-(--duration-feedback) ease-(--ease-motion) data-starting-style:opacity-0 data-starting-style:scale-[0.96] data-ending-style:opacity-0 data-ending-style:scale-[0.96]";

export const CODE_FACE = "font-(family-name:--font-code)";

export const compactAgeText = (atMs: number, nowMs: number): string => {
  const age = Math.max(0, nowMs - atMs);

  if (age < MINUTE_MS) {
    return "now";
  }

  if (age < HOUR_MS) {
    return `${String(Math.floor(age / MINUTE_MS))}m`;
  }

  return age < DAY_MS
    ? `${String(Math.floor(age / HOUR_MS))}h`
    : `${String(Math.floor(age / DAY_MS))}d`;
};

export const lastActivityMs = (row: ThreadRow): number =>
  DateTime.toEpochMillis(row.lastActivityAt);

export const childrenText = (liveChildren: number): string =>
  liveChildren === 1
    ? "1 subagent working"
    : `${String(liveChildren)} subagents working`;

export const rowAge = <Msg>(h: Html.H<Msg>, row: ThreadRow, nowMs: number) =>
  nowMs > 0 &&
  h.time
    .attrs({
      "data-slot": "row-age",
      datetime: DateTime.formatIso(row.lastActivityAt),
      title: formatFullTimestamp(lastActivityMs(row)),
    })
    .class("shrink-0 tabular-nums text-ink-3", TYPE.micro)
    .children(compactAgeText(lastActivityMs(row), nowMs));

export const rowBranch = <Msg>(h: Html.H<Msg>, row: ThreadRow) =>
  Option.isSome(row.branch) &&
  h.span
    .attrs({ "data-slot": "row-branch", title: row.branch.value })
    .class("min-w-0 truncate", CODE_FACE)
    .children(row.branch.value);

const cardLine = <Msg>(
  h: Html.H<Msg>,
  slot: string,
  icon: IconName,
  text: string,
  options: { readonly code?: boolean; readonly title?: string } = {}
) =>
  h.div
    .attr("data-slot", slot)
    .class("flex min-w-0 items-center gap-(--space-2)")
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("inline-flex shrink-0 text-ink-3")
        .children(Icon(h, icon, "small")),
      h.span
        .attr("title", options.title)
        .class("min-w-0 truncate", options.code === true ? CODE_FACE : "")
        .children(text)
    );

const handRunCard = <Msg>(
  h: Html.H<Msg>,
  row: ThreadRow,
  { title }: MachinePlace
) => {
  const { run } = row;
  const standing = Option.map(rowStandingOf(row, true), standingStatus);
  const lines = handRunLines(run, title);

  return (
    (Option.isSome(standing) || lines.length > 0) &&
    h.div
      .attr("data-slot", "card-run")
      .class("flex min-w-0 flex-col gap-(--space-1)")
      .children(
        Option.isSome(standing) &&
          h.span
            .class(TONE_TEXT[standing.value.tone], WEIGHT_MEDIUM)
            .children(standing.value.word),
        lines.map((line) =>
          h.p.key(line).class("[overflow-wrap:anywhere]").children(line)
        )
      )
  );
};

export const threadHoverCardContent = <Msg>(
  h: Html.H<Msg>,
  row: ThreadRow,
  fallbackTitle: string,
  place: Option.Option<MachinePlace>
) => {
  const parsedModel = Option.map(row.model, parseModelSpec);
  const folder = Option.flatMap(
    place,
    (shown) => withFolder(shown, row.folder).folder
  );

  return [
    h.div
      .class("min-w-0 truncate text-ink-1", TYPE.small, WEIGHT_MEDIUM)
      .children(titleOr(row.title, fallbackTitle)),
    h.div
      .class("flex flex-col gap-(--space-1-5) text-ink-2", TYPE.micro)
      .children(
        Option.isSome(place) &&
          cardLine(
            h,
            "card-place",
            "Desktop",
            placeText({ ...place.value, folder: Option.none() })
          ),
        Option.isSome(folder) &&
          cardLine(h, "card-folder", "Folder", folderTail(folder.value), {
            code: true,
            title: folder.value,
          }),
        Option.isSome(place) && handRunCard(h, row, place.value),
        Option.isSome(row.branch) &&
          cardLine(h, "card-branch", "GitBranch", row.branch.value, {
            code: true,
          }),
        Option.isSome(parsedModel) &&
          h.div
            .attr("data-slot", "card-model")
            .class("flex min-w-0 items-center gap-(--space-2)")
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class("inline-flex shrink-0")
                .children(ProviderMark(h, parsedModel.value.spec, "small")),
              h.span
                .attr("title", parsedModel.value.spec)
                .class("min-w-0 truncate")
                .children(parsedModel.value.shortName)
            ),
        row.spent.tokens > 0 &&
          cardLine(h, "card-spend", "Gauge", spentText(row.spent)),
        row.liveChildren > 0 &&
          cardLine(h, "card-children", "Bot", childrenText(row.liveChildren)),
        cardLine(
          h,
          "card-activity",
          "Clock",
          `Last active ${formatFullTimestamp(lastActivityMs(row))}`
        )
      ),
  ];
};
