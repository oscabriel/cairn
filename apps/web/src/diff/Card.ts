import type { DiffStat, TurnDiffFile } from "@cairn/client-logic/DiffTree";
import type { Option } from "effect";
import type { Html } from "effect/ui/html";

export interface ChangedFilesCardInput<Msg> {
  readonly turn: number;
  readonly files: ReadonlyArray<TurnDiffFile>;
  readonly moreFiles: number;
  readonly onOpen: (path: Option.Option<string>) => Msg;
}

export const hasNonZeroStat = (stat: DiffStat): boolean =>
  stat.additions > 0 || stat.deletions > 0;

export const formatCompactCount = (value: number): string => {
  const scaled = (divisor: number, suffix: string) => {
    const amount = value / divisor;

    return `${amount < 10 ? amount.toFixed(1).replace(/\.0$/u, "") : String(Math.round(amount))}${suffix}`;
  };

  if (value < 1000) {
    return String(value);
  }

  return value < 1_000_000 ? scaled(1000, "k") : scaled(1_000_000, "m");
};

export const diffStatLabel = <Msg>(
  h: Html.H<Msg>,
  stat: DiffStat,
  layout: "aligned" | "inline",
  className = ""
) =>
  h.span
    .attr("role", "group")
    .attr(
      "aria-label",
      `${String(stat.additions)} additions, ${String(stat.deletions)} deletions`
    )
    .class(
      `${layout === "inline" ? "inline-flex items-center gap-1 tabular-nums align-middle" : "inline-grid grid-cols-[4ch_4ch] gap-2 text-right tabular-nums align-middle"} ${className}`
    )
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("font-mono text-diff-addition")
        .children(`+${formatCompactCount(stat.additions)}`),
      h.span
        .attr("aria-hidden", "true")
        .class("font-mono text-diff-deletion")
        .children(`-${formatCompactCount(stat.deletions)}`)
    );
