import type { Entry } from "@cairn/protocol/Thread";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { buttonDefaults } from "../ui/Button.ts";
import { glyph } from "../ui/Glyph.ts";
import { iconButton } from "../ui/IconButton.ts";
import { PanelRight } from "../ui/Phosphor.ts";
import type { DiffTarget } from "./Model.ts";
import { latestCheckpointTurn } from "./Toggle.ts";
import type { ToggleViewInputs } from "./Toggle.ts";

const latestByList = new WeakMap<ReadonlyArray<Entry>, Option.Option<number>>();

const latestOfList = (entries: ReadonlyArray<Entry>): Option.Option<number> => {
  const seen = latestByList.get(entries);

  if (seen !== undefined) {
    return seen;
  }

  const latest = latestCheckpointTurn(entries);

  latestByList.set(entries, latest);

  return latest;
};

export const latestAcross = (
  older: ReadonlyArray<Entry>,
  entries: ReadonlyArray<Entry>
): Option.Option<number> =>
  Option.match(latestOfList(entries), {
    onNone: () => latestOfList(older),
    onSome: (turn) =>
      Option.some(
        Math.max(
          turn,
          Option.getOrElse(latestOfList(older), () => turn)
        )
      ),
  });

export const diffToggle = <Msg>(
  h: Html.H<Msg>,
  open: boolean,
  onToggle: Option.Option<Msg>
) =>
  h.span
    .attr("data-slot", "tooltip-trigger")
    .class("flex shrink-0")
    .children(
      iconButton(
        h,
        {
          ...buttonDefaults<Msg>(),
          variant: "ghost",
          label: "Toggle diff panel",
          onClick: onToggle,
          isDisabled: Option.isNone(onToggle),
          isPressed: Option.some(open),
          attributes: {
            "data-slot": "toggle",
            "data-right-panel-toggle": "true",
            "data-testid": "diff-toggle",
            title: Option.isSome(onToggle)
              ? "Toggle diff panel"
              : "No changes to show yet",
          },
        },
        glyph(h, PanelRight, "panel-right", "regular")
      )
    );

export const toggleView = <Msg>(
  h: Html.H<Msg>,
  open: boolean,
  { entries, older, threadId }: ToggleViewInputs,
  onToggle: (target: DiffTarget) => Msg
) =>
  diffToggle(
    h,
    open,
    Option.zipWith(
      threadId,
      latestAcross(older, entries),
      (pageThreadId, turn) => onToggle({ threadId: pageThreadId, turn })
    )
  );
