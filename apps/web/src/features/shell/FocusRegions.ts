import { Effect, Option, Schema } from "effect";
import { Command, Component } from "effect/ui";

interface Region {
  readonly area: string;
  readonly targets: ReadonlyArray<string>;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const FOCUS_REGIONS: ReadonlyArray<Region> = [
  {
    area: '[data-slot="sidebar"]',
    targets: ['[data-slot="thread-row"][tabindex="0"]', FOCUSABLE],
  },
  { area: '[aria-label="Transcript"]', targets: [] },
  { area: '[data-slot="composer"]', targets: ["textarea", FOCUSABLE] },
  { area: '[data-slot="side-panel"]', targets: [FOCUSABLE] },
];

interface Placed {
  readonly area: Element;
  readonly target: HTMLElement;
}

const isShown = (element: Element): boolean =>
  element.checkVisibility({ visibilityProperty: true }) &&
  element.closest("[inert]") === null;

const isHtmlElement = (element: Element): element is HTMLElement =>
  element instanceof HTMLElement;

const firstShown = (
  within: Element,
  selector: string
): Option.Option<HTMLElement> =>
  Option.fromUndefinedOr(
    [...within.querySelectorAll<HTMLElement>(selector)].find(isShown)
  );

const targetOf = (area: Element, region: Region): Option.Option<HTMLElement> =>
  region.targets.length === 0
    ? Option.filter(Option.liftPredicate(area, isHtmlElement), isShown)
    : Option.firstSomeOf(
        region.targets.map((selector) => firstShown(area, selector))
      );

export const focusRegionsOf = (root: ParentNode): ReadonlyArray<Placed> =>
  FOCUS_REGIONS.flatMap((region) =>
    [...root.querySelectorAll(region.area)].flatMap((area) =>
      Option.toArray(
        Option.map(targetOf(area, region), (target) => ({ area, target }))
      )
    )
  );

export const steppedRegionOf = (
  regions: ReadonlyArray<Placed>,
  active: Option.Option<Element>,
  step: number
): Option.Option<HTMLElement> => {
  if (regions.length === 0) {
    return Option.none();
  }

  const at = Option.match(active, {
    onNone: () => -1,
    onSome: (element) =>
      regions.findIndex((placed) => placed.area.contains(element)),
  });
  const before = step > 0 ? -1 : regions.length;
  const from = at === -1 ? before : at;

  return Option.map(
    Option.fromUndefinedOr(
      regions[
        (((from + step) % regions.length) + regions.length) % regions.length
      ]
    ),
    (placed) => placed.target
  );
};

export const focusRegionStep = (document: Document, step: number): boolean =>
  Option.match(
    steppedRegionOf(
      focusRegionsOf(document),
      Option.fromNullishOr(document.activeElement),
      step
    ),
    {
      onNone: () => false,
      onSome: (target) => {
        if (!target.hasAttribute("tabindex") && target.tabIndex < 0) {
          target.setAttribute("tabindex", "-1");
        }

        target.focus({ preventScroll: true });

        return true;
      },
    }
  );

export const FocusRegion = Command.make(
  "FocusRegion",
  { args: { step: Schema.Finite } },
  ({ step }) =>
    Effect.sync(() => {
      focusRegionStep(globalThis.document, step);

      return Component.noop;
    })
);
