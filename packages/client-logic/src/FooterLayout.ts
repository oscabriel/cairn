import { Option, Schema } from "effect";

export const COMPOSER_FOOTER_COMPACT_BREAKPOINT_PX = 620;

export const COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX = 780;

const RESTING_IMAGE_THUMBNAIL_LIMIT = 3;

export const getRestingComposerImagePreviewCounts = (imageCount: number) => {
  const visibleCount = Math.min(imageCount, RESTING_IMAGE_THUMBNAIL_LIMIT);

  return {
    visibleCount,
    overflowCount: Math.max(0, imageCount - visibleCount),
  };
};

export const shouldUseCompactComposerFooter = (
  width: Option.Option<number>,
  hasWideActions = false
): boolean => {
  const breakpoint = hasWideActions
    ? COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX
    : COMPOSER_FOOTER_COMPACT_BREAKPOINT_PX;

  return Option.exists(width, (measured) => measured < breakpoint);
};

export const shouldUseCompactComposerPrimaryActions = (
  width: Option.Option<number>,
  hasWideActions: boolean
): boolean =>
  hasWideActions &&
  Option.exists(
    width,
    (measured) => measured < COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX
  );

export interface RestingLayoutFacts {
  readonly isExistingThread: boolean;
  readonly isMobileViewport: boolean;
  readonly isScrollCollapsed: boolean;
  readonly hasExpandedChrome: boolean;
  readonly hasMultilinePrompt: boolean;
  readonly timelineOverflows: boolean;
}

export const shouldUseRestingComposerLayout = (
  facts: RestingLayoutFacts
): boolean =>
  facts.isExistingThread &&
  !facts.isMobileViewport &&
  facts.timelineOverflows &&
  facts.isScrollCollapsed &&
  !facts.hasMultilinePrompt &&
  !facts.hasExpandedChrome;

export const COMPOSER_RESTING_EXPANSION_MIN_PX = 94;

export interface TimelineInsetFacts {
  readonly currentInset: number;
  readonly overlayHeight: number;
  readonly isResting: boolean;
  readonly restingOnlyHeight: number;
  readonly expandedNoticesHeight: number;
}

export const resolveComposerTimelineInset = (
  facts: TimelineInsetFacts
): number => {
  const overlayHeight = Math.ceil(
    facts.overlayHeight - facts.expandedNoticesHeight
  );

  return facts.isResting
    ? Math.max(
        facts.currentInset,
        overlayHeight +
          (facts.currentInset === 0
            ? COMPOSER_RESTING_EXPANSION_MIN_PX - facts.restingOnlyHeight
            : 0)
      )
    : overlayHeight;
};

export const overlayComposerIsResting = (
  composerMounted: boolean,
  composerReportedResting: boolean
): boolean => composerMounted && composerReportedResting;

export const shouldAnimateComposerRestingTransition = (
  hasCompletedInitialLayout: boolean,
  stateChanged: boolean,
  hasInterruptedAnimation: boolean
): boolean =>
  hasCompletedInitialLayout && (stateChanged || hasInterruptedAnimation);

export const ControlsMeasurement = Schema.Struct({
  gap: Schema.Finite,
  naturalFixedWidth: Schema.Finite,
  minimumFixedWidth: Schema.Finite,
  blockWidths: Schema.Array(Schema.Finite),
  overflowWidth: Schema.Finite,
  iconOnlyBlockWidths: Schema.Option(Schema.Array(Schema.Finite)),
});

export type ControlsMeasurement = typeof ControlsMeasurement.Type;

export const ControlsLayout = Schema.Struct({
  hiddenCount: Schema.Int,
  iconOnlyCount: Schema.Int,
  visible: Schema.Boolean,
});

export type ControlsLayout = typeof ControlsLayout.Type;

const controlsWidth = (
  input: ControlsMeasurement,
  hiddenCount: number,
  fixedWidth: number,
  iconOnlyCount: number
): number => {
  const { blockWidths, gap } = input;
  const visibleCount = blockWidths.length - hiddenCount;

  const iconWidths = Option.getOrElse(
    input.iconOnlyBlockWidths,
    () => blockWidths
  );

  let blocks = 0;

  for (let index = 0; index < visibleCount; index += 1) {
    const iconOnly = index >= blockWidths.length - iconOnlyCount;

    blocks += (iconOnly ? iconWidths[index] : blockWidths[index]) ?? 0;
  }

  return (
    fixedWidth +
    blocks +
    (hiddenCount > 0 ? input.overflowWidth : 0) +
    gap * (visibleCount + (hiddenCount > 0 ? 1 : 0))
  );
};

export const resolveRestingComposerControlsNaturalWidth = (
  input: ControlsMeasurement
): number => controlsWidth(input, 0, input.naturalFixedWidth, 0);

const SLACK_PX = 1;

export const resolveRestingComposerControlsLayout = (
  input: ControlsMeasurement,
  hostWidth: number,
  previous: Option.Option<ControlsLayout>
): ControlsLayout => {
  const blockCount = input.blockWidths.length;
  const iconSteps = Option.isSome(input.iconOnlyBlockWidths) ? blockCount : 0;

  const previousStep = Option.match(previous, {
    onNone: () => 0,
    onSome: (last) =>
      last.hiddenCount > 0
        ? iconSteps + Math.min(last.hiddenCount, blockCount)
        : Math.min(last.iconOnlyCount, iconSteps),
  });

  const widthAtStep = (candidate: number, fixedWidth: number) =>
    controlsWidth(
      input,
      Math.max(0, candidate - iconSteps),
      fixedWidth,
      Math.min(candidate, iconSteps)
    );

  let step = 0;

  while (
    step < iconSteps + blockCount &&
    widthAtStep(step, input.naturalFixedWidth) >
      hostWidth - (step < previousStep ? SLACK_PX : 0)
  ) {
    step += 1;
  }

  const minimumWidth = widthAtStep(step, input.minimumFixedWidth);
  const wasHidden = Option.exists(previous, (last) => !last.visible);

  return {
    hiddenCount: Math.max(0, step - iconSteps),
    iconOnlyCount: Math.min(step, iconSteps),
    visible: wasHidden
      ? minimumWidth <= hostWidth - SLACK_PX
      : minimumWidth <= hostWidth,
  };
};

const CONTEXT_STRIP_EXPAND_HYSTERESIS_PX = 16;

export const resolveContextStripLabelsCompact = (
  compact: boolean,
  neededWidth: number,
  availableWidth: number
): boolean =>
  compact
    ? neededWidth > availableWidth - CONTEXT_STRIP_EXPAND_HYSTERESIS_PX
    : neededWidth > availableWidth;

export interface HorizontalBox {
  readonly top: number;
  readonly left: number;
  readonly right: number;
}

export const resolveScrollToEndClearance = (
  overlayHeight: number,
  mainSurfaceTop: number,
  button: Omit<HorizontalBox, "top">,
  attachments: ReadonlyArray<HorizontalBox>
): number => {
  let contentTop = mainSurfaceTop;
  let top = contentTop;

  for (const attachment of attachments) {
    contentTop = Math.min(contentTop, attachment.top);

    if (attachment.left < button.right && attachment.right > button.left) {
      top = Math.min(top, attachment.top);
    }
  }

  return Math.ceil(overlayHeight - (top - contentTop));
};
