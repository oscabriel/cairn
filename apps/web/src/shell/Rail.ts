// The project rail (the user, 2026-10-29): one bubble per folder project, at the far left on a
// desktop and across the top of the sidebar sheet on a phone. A bubble is a small tile with the
// look's tight corner, filled edge to edge by the project's favicon (found on the server as t3code
// finds it, `/api/projects/<id>/favicon`), or the project's first letter in the code face when it
// has none. The selected project's letter tile is filled with the ink; a favicon cannot be, so it
// is ringed instead (Ink, the user, 2026-11-14). A small mark on a bubble says a thread in that
// project needs the user or is working. No global inbox. Below the last bubble (after it, in the
// sheet's row), a bare + of the same size adds a project. Cairn's mark, three stacked stones in the
// ink, heads the rail (the user, 2026-11-14); the favicon and app icons draw the same three.

import { onlyIf } from "@cairn/client-logic/OnlyIf";
import type { ProjectId } from "@cairn/protocol/Ids";
import type { ProjectShell } from "@cairn/protocol/Shell";
import { Option } from "effect";
import type { Html, HtmlBuilder } from "foldkit/html";

import { FEEDBACK_MOTION, FOCUS_RING, TYPE } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { glyph, statusGlyph } from "../ui/Glyph.ts";
import { Plus } from "../ui/Phosphor.ts";
import { TONE_TEXT } from "../ui/Tone.ts";
import type { ProjectMark } from "./Derived.ts";
import { projectLetterOf } from "./Derived.ts";
import { Message } from "./Message.ts";
import type { FaviconState } from "./Model.ts";

/** The address of a project's favicon on the brain. */
export const projectFaviconUrl = (projectId: ProjectId): string =>
  `/api/projects/${encodeURIComponent(projectId)}/favicon`;

/** Which way the rail runs: a column at the left edge, or a row across the sheet's top. */
export type RailDirection = "column" | "row";

/** One bubble as the rail draws it. */
export interface RailBubble {
  readonly project: ProjectShell;
  readonly isSelected: boolean;
  readonly mark: ProjectMark;
  /** How its favicon request ended; none while it loads. */
  readonly favicon: Option.Option<FaviconState>;
  /** Where its favicon is asked for (`projectFaviconUrl` in the app). */
  readonly faviconUrl: string;
}

const MARK_WORDS: Readonly<Record<ProjectMark, string>> = {
  needs: "a thread needs you",
  working: "a thread is working",
  none: "",
};

// What every tile shares: its size (a finger's on a coarse pointer), corner and feedback.
const TILE = classNames(
  "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-(--radius-small) text-ink-2 hover:text-ink-1 pointer-coarse:size-(--hit-target)",
  FOCUS_RING,
  FEEDBACK_MOTION
);

// A project's tile: a hairline square. Selected, a letter tile fills with the ink; a favicon tile
// is ringed, outside the box on a pseudo-element, so the focus ring (an outline) stays the only
// ring the button itself draws.
const BUBBLE = classNames(
  TILE,
  "border border-stroke-2 hover:border-ink-3",
  "data-[face=letter]:aria-current:border-transparent data-[face=letter]:aria-current:bg-accent-fill data-[face=letter]:aria-current:text-accent-ink",
  "after:pointer-events-none after:absolute after:-inset-[3px] after:rounded-[calc(var(--radius-small)+3px)] after:border-[1.5px] after:border-transparent data-[face=favicon]:aria-current:after:border-ink-1"
);

// The + tile: bare until the pointer is on it.
const ADD_TILE = classNames(TILE, "hover:bg-select-2");

const pip = (h: HtmlBuilder<Message>, mark: ProjectMark): Html =>
  mark === "none"
    ? h.empty
    : h.span(
        [
          h.DataAttribute("testid", "rail-mark"),
          h.Class(
            classNames(
              "absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-(--radius-round) bg-surface-rail",
              TONE_TEXT[mark === "needs" ? "waiting" : "working"]
            )
          ),
        ],
        [statusGlyph(h, mark === "needs" ? "needs" : "busy", "small")]
      );

const face = (
  h: HtmlBuilder<Message>,
  bubble: RailBubble
): ReadonlyArray<Html> => {
  const loaded = Option.contains(bubble.favicon, "loaded");
  const missing = Option.contains(bubble.favicon, "missing");

  const letter = h.span(
    [
      h.DataAttribute("testid", "rail-letter"),
      h.AriaHidden(true),
      h.Class(
        classNames(
          "font-(family-name:--font-code) lowercase",
          TYPE.small,
          loaded && "invisible"
        )
      ),
    ],
    [projectLetterOf(bubble.project)]
  );

  if (missing) {
    return [letter];
  }

  return [
    letter,
    // Shown once it loads; until then, and when the project has none, the letter shows.
    h.img([
      h.DataAttribute("testid", "rail-favicon"),
      h.Src(bubble.faviconUrl),
      h.Alt(""),
      h.Draggable(false),
      h.OnLoad(Message.LoadedFavicon({ projectId: bubble.project.id })),
      h.OnError(Message.FailedFavicon({ projectId: bubble.project.id })),
      h.Class(
        classNames(
          "absolute inset-0 size-full rounded-[calc(var(--radius-small)-1px)] object-cover",
          !loaded && "opacity-0"
        )
      ),
    ]),
  ];
};

const bubbleView = (h: HtmlBuilder<Message>, bubble: RailBubble): Html => {
  const words = MARK_WORDS[bubble.mark];

  return h.button(
    [
      h.Type("button"),
      h.DataAttribute("testid", "rail-project"),
      h.AriaLabel(
        words === ""
          ? bubble.project.title
          : `${bubble.project.title}, ${words}`
      ),
      h.Title(bubble.project.title),
      h.DataAttribute(
        "face",
        Option.contains(bubble.favicon, "loaded") ? "favicon" : "letter"
      ),
      ...onlyIf(bubble.isSelected, h.AriaCurrent("true")),
      h.OnClick(Message.ClickedProject({ projectId: bubble.project.id })),
      h.Class(BUBBLE),
    ],
    [...face(h, bubble), pip(h, bubble.mark)]
  );
};

/** Cairn's mark: three stones, stacked, in the ink. Decoration: the page's title names the app. */
const brandMark = (h: HtmlBuilder<Message>, direction: RailDirection): Html =>
  h.svg(
    [
      h.Attribute("viewBox", "0 0 14 14"),
      h.Attribute("aria-hidden", "true"),
      h.Attribute("focusable", "false"),
      h.DataAttribute("testid", "rail-brand"),
      h.Class(
        classNames(
          "size-3.5 shrink-0 fill-current text-ink-1",
          direction === "column"
            ? "mt-(--space-2) mb-(--space-2)"
            : "me-(--space-1)"
        )
      ),
    ],
    [
      h.rect([
        h.Attribute("x", "4"),
        h.Attribute("y", "0.5"),
        h.Attribute("width", "6"),
        h.Attribute("height", "3.5"),
        h.Attribute("rx", "0.5"),
      ]),
      h.rect([
        h.Attribute("x", "2"),
        h.Attribute("y", "5.25"),
        h.Attribute("width", "10"),
        h.Attribute("height", "3.5"),
        h.Attribute("rx", "0.5"),
      ]),
      h.rect([
        h.Attribute("x", "0"),
        h.Attribute("y", "10"),
        h.Attribute("width", "14"),
        h.Attribute("height", "3.5"),
        h.Attribute("rx", "0.5"),
      ]),
    ]
  );

/** The + tile: a project tile's size, with a plus and no box. */
const addBubble = (h: HtmlBuilder<Message>): Html =>
  h.button(
    [
      h.Type("button"),
      h.DataAttribute("testid", "rail-add-project"),
      h.AriaLabel("Add project"),
      h.Title("Add project"),
      h.OnClick(Message.ClickedAddProject()),
      h.Class(ADD_TILE),
    ],
    [glyph(h, Plus, "plus", "regular")]
  );

/** The rail: Cairn's mark, a bubble per folder project, the selected one marked, then the +. */
export const rail = (
  h: HtmlBuilder<Message>,
  direction: RailDirection,
  bubbles: ReadonlyArray<RailBubble>
): Html =>
  h.nav(
    [
      h.DataAttribute("testid", "shell-rail"),
      h.AriaLabel("Projects"),
      h.Class(
        direction === "column"
          ? "flex w-14 shrink-0 flex-col items-center gap-(--space-2) overflow-y-auto border-e border-stroke-1 bg-surface-rail py-(--space-3)"
          : "flex shrink-0 flex-row items-center gap-(--space-2) overflow-x-auto border-b border-stroke-1 bg-surface-rail px-(--space-4) py-(--space-3)"
      ),
    ],
    [
      brandMark(h, direction),
      ...bubbles.map((bubble) => bubbleView(h, bubble)),
      addBubble(h),
    ]
  );
