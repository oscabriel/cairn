// The diff panel's update, as plain functions of its Model, a message and its props, which
// `DiffPanelComponent` (`View.ts`) applies: each returns the next Model, the Commands to run and the
// Events for the thread page. Every request bumps `version`, so a slow answer for a scope or a turn
// the user already left is dropped. Props naming another opening start the panel over there.

import { Option } from "effect";
import { UiStruct } from "effect/ui";
import type { Command } from "effect/ui";

import { FetchDiff, scrollToFile } from "./Command.ts";
import { DiffPanelEvents, DiffPanelMessage } from "./Message.ts";
import { DiffLoad, openingOf, sameOpening } from "./Model.ts";
import type { DiffOpening, DiffPanelModel, DiffPanelProps } from "./Model.ts";

/** A Command the panel runs. */
export type DiffCommand = Command.Command<DiffPanelMessage, FetchDiff>;

/** One step of the panel: its next Model, the Commands to run, and the Events for its parent. */
export interface DiffStep {
  readonly model: DiffPanelModel;
  readonly commands: ReadonlyArray<DiffCommand>;
  readonly events: ReadonlyArray<DiffPanelEvents>;
}

const stay = (model: DiffPanelModel): DiffStep => ({
  model,
  commands: [],
  events: [],
});

/** Asks for the patch of the panel's opening with its current scope and whitespace switch. */
const refetch = (model: DiffPanelModel): DiffStep => {
  const version = model.version + 1;

  return {
    model: UiStruct.evolve(model, { version, load: DiffLoad.Loading() }),
    commands: [
      FetchDiff.make({
        version,
        threadId: model.opened.threadId,
        turn: model.opened.turn,
        scope: model.scope,
        ignoreWhitespace: model.ignoreWhitespace,
      }),
    ],
    events: [],
  };
};

/** The panel at `opening`, its whitespace switch `ignoreWhitespace`, asking for the patch. */
const openAt = (
  opening: DiffOpening,
  ignoreWhitespace: boolean,
  from: Pick<
    DiffPanelModel,
    "version" | "highlightedLanguages" | "highlightedCode"
  >
): DiffStep =>
  refetch({
    opened: opening,
    scope: opening.scope,
    ignoreWhitespace,
    selectedPath: opening.path,
    load: DiffLoad.Loading(),
    version: from.version,
    highlightedLanguages: from.highlightedLanguages,
    highlightedCode: from.highlightedCode,
  });

/** The panel as it mounts: at its props' opening, asking for the patch (version 1). */
export const initFromProps = (props: DiffPanelProps): DiffStep =>
  openAt(openingOf(props), props.ignoreWhitespace, {
    version: 0,
    highlightedLanguages: [],
    highlightedCode: 0,
  });

/** The diff panel's update. */
export const update = (
  model: DiffPanelModel,
  message: DiffPanelMessage,
  props: DiffPanelProps
): DiffStep =>
  DiffPanelMessage.match(message, {
    ChangedOpening: () =>
      sameOpening(model.opened, openingOf(props))
        ? stay(model)
        : openAt(openingOf(props), model.ignoreWhitespace, model),
    ClickedClose: () => ({
      model,
      commands: [],
      events: [DiffPanelEvents.Closed()],
    }),
    ClickedScope: ({ scope }) =>
      scope === model.scope
        ? stay(model)
        : refetch(UiStruct.evolve(model, { scope })),
    ToggledWhitespace: () => {
      const ignoreWhitespace = !model.ignoreWhitespace;
      const step = refetch(UiStruct.evolve(model, { ignoreWhitespace }));

      return {
        ...step,
        events: [DiffPanelEvents.ChangedWhitespace({ ignoreWhitespace })],
      };
    },
    ClickedRetry: () => refetch(model),
    ClickedFile: ({ path }) => ({
      model: UiStruct.evolve(model, { selectedPath: Option.some(path) }),
      commands: [scrollToFile(path)],
      events: [],
    }),
    SucceededFetchDiff: ({ patch, version }) => {
      if (version !== model.version) {
        return stay(model);
      }

      const next = UiStruct.evolve(model, { load: DiffLoad.Loaded({ patch }) });

      return {
        model: next,
        commands: Option.match(model.selectedPath, {
          onNone: () => [],
          onSome: (path) => [scrollToFile(path)],
        }),
        events: [],
      };
    },
    FailedFetchDiff: ({ message: reason, version }) =>
      version === model.version
        ? stay(
            UiStruct.evolve(model, {
              load: DiffLoad.Failed({ message: reason }),
            })
          )
        : stay(model),
    CompletedScrollToFile: () => stay(model),
    LoadedLanguage: ({ language }) =>
      model.highlightedLanguages.includes(language)
        ? stay(model)
        : stay(
            UiStruct.evolve(model, {
              highlightedLanguages: (languages) => [...languages, language],
            })
          ),
    HighlightedCode: ({ language }) =>
      stay(
        UiStruct.evolve(model, {
          highlightedLanguages: (languages) =>
            languages.includes(language) ? languages : [...languages, language],
          highlightedCode: (count) => count + 1,
        })
      ),
    FailedLanguage: () => stay(model),
  });
