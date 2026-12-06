// The look catalogue (`/__look`, dev builds only): every primitive in every state, in the
// one look (Stone revised) in dark or light, picked by the switch at its top or by `?theme=` in its
// address. It is the page `judges/look-rules.ts` judges at 390 and 1,440 px and the one the look
// tool screenshots; it draws with the design tokens only, so a token change shows here first.
//
// Each primitive has its section (`data-testid="look-<primitive>"`) and each state its specimen
// (`data-look-state="<primitive>/<state>"`), so a judge or a screenshot can name one. Hover and
// focus are shown without a pointer or a keyboard through the primitives' `data-hover` and
// `data-focus` hooks. The production build never includes this page: its only entry is
// `apps/web/index.html`, and `Budget.test.ts` fails if any emitted file carries the catalogue.

import { HOLD_LABELS, THREAD_LABELS } from "@cairn/client-logic/ThreadState";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { banner } from "../Banner.ts";
import { BUTTON_VARIANTS, button, buttonDefaults } from "../Button.ts";
import type { ButtonConfig, ButtonSize } from "../Button.ts";
import { card, cardText, recordLines } from "../Card.ts";
import type { Child } from "../Child.ts";
import { chip, toggleChip } from "../Chip.ts";
import { TYPE, WEIGHT_STRONG } from "../Classes.ts";
import { classNames } from "../ClassNames.ts";
import { disclosure } from "../Disclosure.ts";
import { fieldDefaults, inputField, textareaField } from "../Field.ts";
import type { FieldConfig } from "../Field.ts";
import { glyph, markOfTone, STATUS_MARKS, statusGlyph } from "../Glyph.ts";
import type { GlyphSize } from "../Glyph.ts";
import { iconButton } from "../IconButton.ts";
import { kbd, shortcut } from "../Kbd.ts";
import { menuPanel } from "../Menu.ts";
import type { MenuItemLook, PanelItem } from "../Menu.ts";
import { meter, progress } from "../Meter.ts";
import { Copy, Ellipsis, Plus, Search, Settings, X } from "../Phosphor.ts";
import { row, rowDefaults } from "../Row.ts";
import type { RowConfig, RowContent } from "../Row.ts";
import { modalSheet, sheet, sheetDefaults } from "../Sheet.ts";
import { statusChip, statusOfLabel } from "../StatusChip.ts";
import { TONES, TONE_TEXT } from "../Tone.ts";
import type { Tone } from "../Tone.ts";
import { tooltipBubble } from "../Tooltip.ts";
import { shellSpecimens } from "./ShellSpecimens.ts";

/** A theme: the `dark` class or its absence. */
export const Theme = Schema.Literals(["dark", "light"]);

/** A theme. */
export type Theme = typeof Theme.Type;

/** The catalogue's state: the theme it draws in, and what its live specimens hold. */
export const Model = Schema.Struct({
  theme: Theme,
  /** The toggle chips that are pressed. */
  filters: Schema.Array(Schema.String),
  /** Whether the live sheet is over the page: the kit's dialog, opened by its button. */
  isSheetOpen: Schema.Boolean,
  /** The live disclosures that are open, by id. */
  openDisclosures: Schema.Array(Schema.String),
  /** What the live field holds. */
  answer: Schema.String,
});

/** The catalogue's state. */
export type Model = typeof Model.Type;

/** What the catalogue's switch and live specimens send. */
export const Message = UiSchema.TaggedEnum({
  ChoseTheme: { theme: Theme },
  ToggledFilter: { filter: Schema.String },
  /** A still specimen was used; the catalogue shows states and keeps none. */
  IgnoredSpecimen: {},
  OpenedSheet: {},
  ClosedSheet: {},
  ToggledDisclosure: { id: Schema.String, isOpen: Schema.Boolean },
  TypedAnswer: { value: Schema.String },
});

/** What the catalogue's switch and live specimens send. */
export type Message = typeof Message.Type;

/** The catalogue's props: the address's query, which names its first theme. */
export const CatalogueProps = Schema.Struct({ search: Schema.String });

/** The live sheet's dialog id. */
const LIVE_SHEET_ID = "look-sheet-live";

const decodeTheme = Schema.decodeUnknownOption(Theme);

/** The catalogue as an address asks for it: `?theme=`, else dark. */
export const initialOf = (search: string): Model => {
  const query = new URLSearchParams(search);

  return {
    theme: Option.getOrElse(
      decodeTheme(query.get("theme")),
      () => "dark" as const
    ),
    filters: ["Open"],
    isSheetOpen: false,
    openDisclosures: ["look-disclosure-phase"],
    answer: "",
  };
};

// ---------------------------------------------------------------------------------------------
// Layout

type H = Html.H<Message>;

const HOVER = { "data-hover": "" };

const FOCUS = { "data-focus": "" };

/** One state of one primitive, captioned with the state's name. */
const specimen = <R>(
  h: H,
  state: string,
  caption: string,
  content: ReadonlyArray<Child<Message, R>>,
  layout = "flex flex-wrap items-center gap-(--space-2)"
) =>
  h.figure
    .attr("data-look-state", state)
    .class("flex min-w-0 flex-col gap-(--space-1-5)")
    .children(
      h.div.class(classNames("min-w-0", layout)).children(...content),
      h.figcaption.class(classNames("text-ink-3", TYPE.small)).children(caption)
    );

const SECTION_CLASS =
  "flex min-w-0 flex-col gap-(--space-4) rounded-(--radius-large) border border-stroke-1 bg-surface-sidebar p-(--space-4)";

/** One primitive's section: its name and its specimens. */
const section = <R>(
  h: H,
  id: string,
  title: string,
  specimens: ReadonlyArray<Child<Message, R>>,
  wide = false
) =>
  h.section
    .attr("data-testid", `look-${id}`)
    .attr("aria-label", title)
    .class(classNames(SECTION_CLASS, wide && "lg:col-span-2"))
    .children(
      h.h2
        .class(classNames("text-ink-1", TYPE.title, WEIGHT_STRONG))
        .children(title),
      h.div
        .class(
          "grid min-w-0 grid-cols-1 gap-(--space-4) sm:grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]"
        )
        .children(...specimens)
    );

// ---------------------------------------------------------------------------------------------
// Specimens

const buttonOf = (
  h: H,
  config: Partial<ButtonConfig<Message>>,
  label: string
) => button(h, { ...buttonDefaults<Message>(), ...config }, [label]);

const buttons = (h: H) =>
  section(h, "button", "Button", [
    ...(["regular", "small"] as const).flatMap((size: ButtonSize) =>
      BUTTON_VARIANTS.map((variant) =>
        specimen(h, `button/${variant}-${size}`, `${variant}, ${size}`, [
          buttonOf(h, { variant, size }, "Rest"),
          buttonOf(h, { variant, size, attributes: HOVER }, "Hover"),
          buttonOf(h, { variant, size, attributes: FOCUS }, "Focus"),
          buttonOf(h, { variant, size, isBusy: true }, "Busy"),
          buttonOf(h, { variant, size, isDisabled: true }, "Disabled"),
        ])
      )
    ),
    specimen(h, "button/toggle", "toggle: off, on", [
      buttonOf(h, { isPressed: Option.some(false) }, "Off"),
      buttonOf(h, { isPressed: Option.some(true) }, "On"),
      buttonOf(h, { variant: "ghost", isPressed: Option.some(false) }, "Off"),
      buttonOf(h, { variant: "ghost", isPressed: Option.some(true) }, "On"),
    ]),
    specimen(h, "button/glyph", "with a glyph", [
      button(h, { ...buttonDefaults<Message>(), variant: "primary" }, [
        glyph(h, Plus, "plus", "regular"),
        "New thread",
      ]),
      button(h, { ...buttonDefaults<Message>(), size: "small" }, [
        glyph(h, Copy, "copy", "small"),
        "Copy",
      ]),
    ]),
  ]);

const ICON_STATES = ["rest", "hover", "focus", "busy", "disabled"] as const;

type IconState = (typeof ICON_STATES)[number];

const FORCED: Readonly<Record<IconState, Html.Attributes>> = {
  rest: {},
  hover: HOVER,
  focus: FOCUS,
  busy: {},
  disabled: {},
};

const iconButtons = (h: H) => {
  const of = (
    variant: ButtonConfig<Message>["variant"],
    size: ButtonSize,
    state: IconState
  ) =>
    iconButton(
      h,
      {
        ...buttonDefaults<Message>(),
        variant,
        size,
        isBusy: state === "busy",
        isDisabled: state === "disabled",
        label: `Settings (${state})`,
        attributes: FORCED[state],
      },
      glyph(h, Settings, "settings", size === "small" ? "small" : "regular")
    );

  return section(h, "icon-button", "Icon button", [
    ...(["regular", "small"] as const).flatMap((size: ButtonSize) =>
      BUTTON_VARIANTS.map((variant) =>
        specimen(
          h,
          `icon-button/${variant}-${size}`,
          `${variant}, ${size}: rest, hover, focus, busy, disabled`,
          ICON_STATES.map((state) => of(variant, size, state))
        )
      )
    ),
    specimen(h, "icon-button/tooltip", "with its tooltip", [
      iconButton(
        h,
        {
          ...buttonDefaults<Message>(),
          variant: "ghost",
          label: "More actions",
          attributes: { "aria-describedby": "look-tooltip-more" },
        },
        glyph(h, Ellipsis, "ellipsis", "regular")
      ),
      tooltipBubble(h, "look-tooltip-more", "More actions"),
    ]),
  ]);
};

const chips = (h: H, model: Model) =>
  section(h, "chip", "Chip", [
    specimen(
      h,
      "chip/tones",
      "every tone",
      TONES.map((tone) =>
        chip(h, tone, {
          glyph: Option.none(),
          label: tone,
          count: Option.none(),
        })
      )
    ),
    specimen(h, "chip/parts", "glyph, count, long label", [
      chip(h, "neutral", {
        glyph: Option.some(glyph(h, Search, "search", "small")),
        label: "Search",
        count: Option.none(),
      }),
      chip(h, "accent", {
        glyph: Option.none(),
        label: "Subagents",
        count: Option.some(12),
      }),
      h.span.class("flex min-w-0 max-w-40").children(
        chip(h, "neutral", {
          glyph: Option.none(),
          label: "a branch name long enough to be cut short by its chip",
          count: Option.none(),
        })
      ),
    ]),
    specimen(h, "chip/toggle", "toggle: pressed, not, hover, focus", [
      ...["Open", "Waiting", "Done"].map((filter) =>
        toggleChip(
          h,
          {
            isPressed: model.filters.includes(filter),
            onClick: Option.some(Message.ToggledFilter({ filter })),
          },
          { glyph: Option.none(), label: filter, count: Option.none() }
        )
      ),
      toggleChip(
        h,
        { isPressed: false, onClick: Option.none(), attributes: HOVER },
        { glyph: Option.none(), label: "Hover", count: Option.none() }
      ),
      toggleChip(
        h,
        { isPressed: false, onClick: Option.none(), attributes: FOCUS },
        { glyph: Option.none(), label: "Focus", count: Option.none() }
      ),
    ]),
  ]);

const statusChips = (h: H) =>
  section(h, "status-chip", "Status chip", [
    specimen(
      h,
      "status-chip/tones",
      "every tone with its mark",
      TONES.map((tone) =>
        statusChip(h, { tone, mark: markOfTone(tone), word: tone })
      )
    ),
    specimen(
      h,
      "status-chip/labels",
      "every thread label",
      Object.values(THREAD_LABELS).map((label) =>
        statusChip(h, statusOfLabel(label))
      )
    ),
    specimen(
      h,
      "status-chip/holds",
      "every hold label",
      Object.values(HOLD_LABELS).map((label) =>
        statusChip(h, statusOfLabel(label))
      )
    ),
  ]);

const glyphs = (h: H) =>
  section(
    h,
    "glyph",
    "Glyph",
    (["small", "regular", "large"] as const).map((size: GlyphSize) =>
      specimen(
        h,
        `glyph/${size}`,
        `status marks, ${size}`,
        STATUS_MARKS.map((mark) =>
          h.span
            .class(
              TONE_TEXT[
                TONES.find((tone) => markOfTone(tone) === mark) ?? "neutral"
              ]
            )
            .children(statusGlyph(h, mark, size))
        )
      )
    )
  );

const rowOf = (
  h: H,
  config: Partial<RowConfig<Message>>,
  content: Partial<RowContent<Message>>
) =>
  row(
    h,
    { ...rowDefaults<Message>(), ...config },
    {
      leading: Option.some(
        h.span.class(TONE_TEXT.done).children(statusGlyph(h, "done", "regular"))
      ),
      title: "Port the request card",
      meta: Option.some("4m"),
      hint: Option.none(),
      trailing: [],
      ...content,
    }
  );

const working = (h: H) =>
  Option.some(
    h.span.class(TONE_TEXT.working).children(statusGlyph(h, "busy", "regular"))
  );

const rows = (h: H) =>
  section(h, "row", "Row", [
    specimen(
      h,
      "row/states",
      "rest, hover, focus, current, emphasised, disabled",
      [
        rowOf(h, {}, { title: "Rest" }),
        rowOf(h, { attributes: HOVER }, { title: "Hover" }),
        rowOf(h, { attributes: FOCUS }, { title: "Focus" }),
        rowOf(h, { isCurrent: true }, { title: "Current" }),
        rowOf(h, { isEmphasised: true }, { title: "Emphasised" }),
        rowOf(h, { isDisabled: true }, { title: "Disabled" }),
      ],
      "flex flex-col"
    ),
    specimen(
      h,
      "row/parts",
      "status, key hint, trailing action, long title",
      [
        rowOf(
          h,
          {},
          {
            leading: working(h),
            title: "Working",
            meta: Option.none(),
            hint: Option.some(shortcut(h, ["Ctrl", "1"])),
          }
        ),
        rowOf(
          h,
          {},
          {
            title:
              "A thread title long enough that it has to be cut short at the end of its row",
            trailing: [
              iconButton(
                h,
                {
                  ...buttonDefaults<Message>(),
                  variant: "ghost",
                  size: "small",
                  label: "Thread actions",
                },
                glyph(h, Ellipsis, "ellipsis", "small")
              ),
            ],
          }
        ),
        rowOf(
          h,
          {},
          {
            leading: working(h),
            title: "A subagent reads the reach note",
            meta: Option.some("$0.04"),
          }
        ),
      ],
      "flex flex-col"
    ),
  ]);

const cards = (h: H) =>
  section(
    h,
    "card",
    "Card",
    [
      ...TONES.map((tone) =>
        specimen(h, `card/${tone}`, tone, [
          card(h, {
            tone,
            title: `A ${tone} card`,
            aside: [
              statusChip(h, { tone, mark: markOfTone(tone), word: tone }),
            ],
            body: [cardText(h, "One paragraph of body text in the card.")],
            actions: [],
          }),
        ])
      ),
      specimen(h, "card/brief", "fields and actions", [
        card(h, {
          tone: "waiting",
          title: "Brief: port pendingUserInput and its tests from the nightly",
          aside: [statusChip(h, statusOfLabel(THREAD_LABELS.go))],
          body: [
            recordLines(h, [
              ["Model", "Opus 5.5"],
              ["Writes", "packages/client-logic/src/PendingCard.ts"],
              ["Result", "a summary and the test count"],
              ["Budget", "$2.00"],
            ]),
          ],
          actions: [
            buttonOf(h, { variant: "ghost" }, "Decline"),
            buttonOf(h, {}, "Send back"),
            buttonOf(h, { variant: "primary" }, "Go"),
          ],
        }),
      ]),
    ],
    true
  );

const menuItemLook = (
  label: string,
  look: Partial<MenuItemLook<Message>> = {}
): MenuItemLook<Message> => ({
  glyph: Option.none(),
  label,
  hint: Option.none(),
  isDestructive: false,
  ...look,
});

const panelItem = (
  look: MenuItemLook<Message>,
  state: Partial<PanelItem<Message>> = {}
): PanelItem<Message> => ({
  look,
  isActive: false,
  isDisabled: false,
  onClick: Option.none(),
  ...state,
});

const menus = (h: H) =>
  section(h, "menu", "Menu", [
    specimen(h, "menu/open", "open: active, hint, disabled, destructive", [
      menuPanel(h, "Thread actions", [
        {
          heading: Option.some("Thread"),
          items: [
            panelItem(
              menuItemLook("Rename", { hint: Option.some(kbd(h, "R")) }),
              { isActive: true }
            ),
            panelItem(
              menuItemLook("Copy link", {
                glyph: Option.some(glyph(h, Copy, "copy", "regular")),
              })
            ),
            panelItem(menuItemLook("Move to project"), { isDisabled: true }),
          ],
        },
        {
          heading: Option.none(),
          items: [
            panelItem(
              menuItemLook("Archive", {
                isDestructive: true,
                glyph: Option.some(glyph(h, X, "x", "regular")),
              })
            ),
          ],
        },
      ]),
    ]),
  ]);

/** A positioned pane a contained sheet covers, with words under it. */
const pane = (h: H, content: Child<Message>) =>
  h.div
    .class(
      "relative h-80 w-full overflow-hidden rounded-(--radius-medium) border border-stroke-1 bg-surface-ground"
    )
    .children(
      h.p
        .class(classNames("p-(--space-4) text-ink-2", TYPE.body))
        .children("The pane under the sheet."),
      content
    );

const sheets = (h: H, model: Model) =>
  section(
    h,
    "sheet",
    "Sheet",
    [
      specimen(
        h,
        "sheet/contained",
        "a panel in a pane, nothing closes it: bottom sheet on the phone, floating from sm, docked from lg",
        [
          pane(
            h,
            sheet(
              h,
              sheetDefaults<Message>("look-sheet-contained", "Steps"),
              [
                cardText(
                  h,
                  "The work panel's steps for a child, or a goal's criteria."
                ),
              ],
              [buttonOf(h, { variant: "primary" }, "Done")]
            )
          ),
        ],
        "flex"
      ),
      specimen(
        h,
        "sheet/dialog",
        "a dialog in a pane, with its close button: bottom sheet on the phone, a card from md",
        [
          pane(
            h,
            sheet(
              h,
              {
                ...sheetDefaults<Message>("look-sheet-dialog", "Rename thread"),
                kind: "dialog",
                onClose: Option.some(Message.IgnoredSpecimen()),
              },
              [cardText(h, "A confirm or a picker: its words and its field.")],
              [
                buttonOf(h, { variant: "ghost" }, "Cancel"),
                buttonOf(h, { variant: "primary" }, "Save"),
              ]
            )
          ),
        ],
        "flex"
      ),
      specimen(h, "sheet/live", "over the page, opened by a button", [
        buttonOf(
          h,
          {
            onClick: Option.some(Message.OpenedSheet()),
            attributes: { "data-testid": "look-open-sheet" },
          },
          "Open sheet"
        ),
        modalSheet(
          h,
          {
            ...sheetDefaults<Message>(LIVE_SHEET_ID, "Criteria"),
            role: "dialog",
            open: model.isSheetOpen,
            onClose: Message.ClosedSheet(),
            attributes: { "data-testid": "look-live-sheet" },
          },
          [cardText(h, "Escape, the scrim or Close dismisses it.")],
          [buttonOf(h, { variant: "primary" }, "Done")]
        ),
      ]),
    ],
    true
  );

const tooltips = (h: H) =>
  section(h, "tooltip", "Tooltip", [
    specimen(h, "tooltip/short", "short", [
      tooltipBubble(h, "look-tooltip-short", "Copy link"),
    ]),
    specimen(h, "tooltip/long", "long, wraps", [
      tooltipBubble(
        h,
        "look-tooltip-long",
        "Stops this subagent; its parent keeps working and is told the child stopped."
      ),
    ]),
  ]);

const fieldOf = (
  id: string,
  label: string,
  config: Partial<FieldConfig<Message>>
): FieldConfig<Message> => ({
  ...fieldDefaults<Message>(id, label),
  ...config,
});

const control = (value: string) => ({
  value,
  placeholder: Option.some("Type an answer"),
  onInput: Option.none<(value: string) => Message>(),
});

const fields = (h: H, model: Model) =>
  section(
    h,
    "field",
    "Input and textarea",
    [
      specimen(h, "field/live", "live, with a hint", [
        inputField(
          h,
          fieldOf("look-field-live", "Answer", {
            hint: Option.some("Sent to the parent first."),
          }),
          {
            value: model.answer,
            placeholder: Option.some("Type an answer"),
            onInput: Option.some((value: string) =>
              Message.TypedAnswer({ value })
            ),
          }
        ),
      ]),
      specimen(h, "field/hover", "hover", [
        inputField(
          h,
          fieldOf("look-field-hover", "Budget", { shellAttributes: HOVER }),
          control("$5.00")
        ),
      ]),
      specimen(h, "field/focus", "focus", [
        inputField(
          h,
          fieldOf("look-field-focus", "Budget", { shellAttributes: FOCUS }),
          control("$5.00")
        ),
      ]),
      specimen(h, "field/invalid", "invalid, with its error", [
        inputField(
          h,
          fieldOf("look-field-invalid", "Budget", {
            error: Option.some("A budget is a dollar amount above zero."),
          }),
          control("five")
        ),
      ]),
      specimen(h, "field/disabled", "disabled", [
        inputField(
          h,
          fieldOf("look-field-disabled", "Budget", { isDisabled: true }),
          control("$5.00")
        ),
      ]),
      specimen(h, "field/parts", "glyph and trailing action", [
        inputField(
          h,
          fieldOf("look-field-parts", "Search", {
            leading: Option.some(glyph(h, Search, "search", "regular")),
            trailing: [
              iconButton(
                h,
                {
                  ...buttonDefaults<Message>(),
                  variant: "ghost",
                  size: "small",
                  label: "Clear search",
                },
                glyph(h, X, "x", "small")
              ),
            ],
          }),
          control("porch")
        ),
      ]),
      specimen(h, "field/textarea", "textarea", [
        textareaField(
          h,
          fieldOf("look-textarea", "Send back with", {
            hint: Option.some("What the brief should change."),
          }),
          control(""),
          3
        ),
      ]),
      specimen(h, "field/textarea-invalid", "textarea, invalid", [
        textareaField(
          h,
          fieldOf("look-textarea-invalid", "Send back with", {
            error: Option.some("Say what should change."),
          }),
          control(""),
          3
        ),
      ]),
    ],
    true
  );

const banners = (h: H) =>
  section(
    h,
    "banner",
    "Banner",
    [
      ...TONES.map((tone: Tone) =>
        specimen(h, `banner/${tone}`, tone, [
          banner(h, {
            tone,
            mark: Option.none(),
            title: `A ${tone} banner.`,
            detail: Option.some("One more line of detail."),
            actions: [],
          }),
        ])
      ),
      specimen(h, "banner/actions", "with actions, long words", [
        banner(h, {
          tone: "waiting",
          mark: Option.none(),
          title: "Waiting on its subagent.",
          detail: Option.some(
            "The run waits for the subagent's answer; send the subagent a note or stop the thread."
          ),
          actions: [
            buttonOf(h, { size: "small", variant: "ghost" }, "Stop"),
            buttonOf(h, { size: "small" }, "Send a note"),
          ],
        }),
      ]),
    ],
    true
  );

/** A fold line's quiet counts, in the words the transcript's fold tally writes. */
const counts = (h: H, words: string) =>
  h.span
    .class(classNames("tabular-nums text-ink-3", TYPE.small))
    .children(words);

const disclosures = (h: H, model: Model) => {
  const live = (
    id: string,
    title: string,
    glyphOf: Option.Option<Child<Message>>,
    tallyOf: Option.Option<Child<Message>>,
    body: ReadonlyArray<Child<Message>>
  ) =>
    disclosure(
      h,
      {
        id,
        isOpen: model.openDisclosures.includes(id),
        onToggle: (isOpen) => Message.ToggledDisclosure({ id, isOpen }),
        isDisabled: false,
        attributes: { "data-look-live-disclosure": "" },
      },
      { glyph: glyphOf, title, tally: tallyOf, body }
    );

  const still = (
    title: string,
    config: {
      readonly isOpen: boolean;
      readonly isDisabled: boolean;
      readonly attributes: Html.Attributes;
    }
  ) =>
    disclosure(
      h,
      {
        id: `look-disclosure-${title.toLowerCase()}`,
        onToggle: () => Message.IgnoredSpecimen(),
        ...config,
      },
      {
        glyph: Option.none(),
        title,
        tally: Option.some(counts(h, "4 agents · 2 working")),
        body: [cardText(h, "The body, below the header.")],
      }
    );

  return section(
    h,
    "disclosure",
    "Disclosure",
    [
      specimen(
        h,
        "disclosure/live",
        "fold, phase and previous agents, live: opening one moves nothing above it",
        [
          h.p
            .class(classNames("text-ink-2", TYPE.body))
            .children("Text above the folds stays where it is."),
          live(
            "look-disclosure-fold",
            "Worked for 4m 12s",
            Option.none(),
            Option.some(counts(h, "4 agents · 2 working · 1 done")),
            [
              rowOf(h, {}, { title: "Read packages/client-logic" }),
              rowOf(h, {}, { title: "Edited Steps.ts" }),
            ]
          ),
          live(
            "look-disclosure-phase",
            "Build",
            working(h),
            Option.some(counts(h, "2 of 4 steps")),
            [
              rowOf(h, {}, { title: "Port deriveWorkflowGroups" }),
              rowOf(h, {}, { title: "Run the steps judge" }),
            ]
          ),
          live(
            "look-disclosure-previous",
            "Previous agents",
            Option.none(),
            Option.some(counts(h, "3 agents")),
            [rowOf(h, {}, { title: "A subagent read the reach note" })]
          ),
        ],
        "flex flex-col gap-(--space-1)"
      ),
      specimen(
        h,
        "disclosure/states",
        "folded, open, hover, focus, disabled",
        [
          still("Folded", { isOpen: false, isDisabled: false, attributes: {} }),
          still("Open", { isOpen: true, isDisabled: false, attributes: {} }),
          still("Hover", {
            isOpen: false,
            isDisabled: false,
            attributes: HOVER,
          }),
          still("Focus", {
            isOpen: false,
            isDisabled: false,
            attributes: FOCUS,
          }),
          still("Disabled", {
            isOpen: false,
            isDisabled: true,
            attributes: {},
          }),
        ],
        "flex flex-col gap-(--space-1)"
      ),
    ],
    true
  );
};

const kbds = (h: H) =>
  section(h, "kbd", "Key hint", [
    specimen(h, "kbd/key", "one key", [kbd(h, "K"), kbd(h, "Enter")]),
    specimen(h, "kbd/shortcut", "shortcut (hidden on a phone)", [
      shortcut(h, ["Ctrl", "K"]),
      shortcut(h, ["Shift", "Ctrl", "P"]),
    ]),
  ]);

const meters = (h: H) =>
  section(h, "meter", "Progress and meter", [
    specimen(
      h,
      "meter/progress",
      "progress: none, some, all, unknown",
      [
        progress(h, "Nodes", Option.some(0)),
        progress(h, "Nodes", Option.some(0.42)),
        progress(h, "Nodes", Option.some(1)),
        progress(h, "Nodes", Option.none()),
      ],
      "flex flex-col gap-(--space-3)"
    ),
    specimen(
      h,
      "meter/reading",
      "meter: under, warning, at the limit, unknown",
      [
        meter(h, "Spend", {
          value: Option.some(1.2),
          max: 5,
          warnAt: 0.8,
          text: "$1.20 of $5.00",
        }),
        meter(h, "Spend", {
          value: Option.some(4.3),
          max: 5,
          warnAt: 0.8,
          text: "$4.30 of $5.00",
        }),
        meter(h, "Spend", {
          value: Option.some(5.6),
          max: 5,
          warnAt: 0.8,
          text: "$5.60 of $5.00",
        }),
        meter(h, "Plan window", {
          value: Option.none(),
          max: 100,
          warnAt: 0.8,
          text: "",
        }),
      ],
      "flex flex-col gap-(--space-3)"
    ),
  ]);

// ---------------------------------------------------------------------------------------------
// The page

// The shell's specimens are whole regions (a sidebar, a header, an overlay), so each takes the
// section's full width rather than one cell of its grid.
const shell = (h: H) =>
  h.section
    .attr("data-testid", "look-shell")
    .attr("aria-label", "Shell")
    .class(classNames(SECTION_CLASS, "lg:col-span-2"))
    .children(
      h.h2
        .class(classNames("text-ink-1", TYPE.title, WEIGHT_STRONG))
        .children("Shell"),
      h.div
        .class("grid min-w-0 grid-cols-1 gap-(--space-4) xl:grid-cols-2")
        .children(
          ...shellSpecimens(h, Message.IgnoredSpecimen()).map(
            ({ caption, content, state }) =>
              specimen(h, state, caption, [content], "flex min-w-0")
          )
        )
    );

const THEMES: ReadonlyArray<Theme> = Theme.literals;

const switches = (h: H, model: Model) =>
  h.header
    .class(
      "sticky top-0 z-(--layer-sticky) flex flex-wrap items-center gap-(--space-3) border-b border-stroke-1 bg-surface-rail px-(--space-4) py-(--space-2)"
    )
    .children(
      h.h1
        .class(classNames("me-auto text-ink-1", TYPE.title, WEIGHT_STRONG))
        .children("Look catalogue"),
      h.div
        .attr("role", "group")
        .attr("aria-label", "Theme")
        .class("flex flex-wrap gap-(--space-1)")
        .children(
          ...THEMES.map((theme) =>
            buttonOf(
              h,
              {
                variant: "ghost",
                size: "small",
                isPressed: Option.some(model.theme === theme),
                onClick: Option.some(Message.ChoseTheme({ theme })),
                attributes: { "data-testid": `look-theme-${theme}` },
              },
              theme
            )
          )
        )
    );

/** The catalogue: the theme switch, then every primitive's section, in the chosen theme. */
export const view = (h: H, model: Model) =>
  h.div
    .attr("data-look-catalogue", "")
    .class(model.theme === "dark" && "dark")
    .children(
      h.div
        .attr("data-ui", "next")
        .attr("data-theme", model.theme)
        .class(
          "min-h-dvh bg-surface-ground font-(family-name:--font-ui) text-ink-1"
        )
        .children(
          switches(h, model),
          h.main
            .class(
              "mx-auto grid w-full max-w-[96rem] min-w-0 grid-cols-1 gap-(--space-4) p-(--space-4) lg:grid-cols-2"
            )
            .children(
              buttons(h),
              iconButtons(h),
              chips(h, model),
              statusChips(h),
              glyphs(h),
              rows(h),
              menus(h),
              cards(h),
              sheets(h, model),
              disclosures(h, model),
              tooltips(h),
              fields(h, model),
              banners(h),
              kbds(h),
              meters(h),
              shell(h)
            )
        )
    );

/**
 * The catalogue: its switch sets the theme; its live specimens keep their state; its still ones
 * keep none. Whoever mounts it provides the attachments' Command Layers, over a connection and a
 * store, for the scratch overlay's composers.
 */
export const Catalogue = Html.component({
  name: "LookCatalogue",
  props: CatalogueProps,
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) => initialOf($.props.search),
  update: {
    ChoseTheme: ($, { theme }) => $.evolve({ theme }),
    ToggledFilter: ($, { filter }) =>
      $.evolve({
        filters: (filters) =>
          filters.includes(filter)
            ? filters.filter((each) => each !== filter)
            : [...filters, filter],
      }),
    IgnoredSpecimen: ($) => $.model,
    OpenedSheet: ($) => $.evolve({ isSheetOpen: true }),
    ClosedSheet: ($) => $.evolve({ isSheetOpen: false }),
    ToggledDisclosure: ($, { id, isOpen }) =>
      $.evolve({
        openDisclosures: (open) =>
          isOpen
            ? [...open.filter((each) => each !== id), id]
            : open.filter((each) => each !== id),
      }),
    TypedAnswer: ($, { value }) => $.evolve({ answer: value }),
  },
  view,
});
