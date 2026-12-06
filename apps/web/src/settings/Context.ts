import type { ShellSnapshot } from "@cairn/protocol/Shell";
import { Equal, Option } from "effect";

import type { SettingsContext } from "./Model.ts";

export interface SettingsInputs {
  readonly epoch: number;
  readonly hasClient: boolean;
  readonly isMac: boolean;
  readonly shell: Option.Option<ShellSnapshot>;
}

export const settingsContextOf = (inputs: SettingsInputs): SettingsContext => ({
  epoch: inputs.epoch,
  hasClient: inputs.hasClient,
  isMac: inputs.isMac,
  projects: Option.match(inputs.shell, {
    onNone: () => [],
    onSome: (shell) =>
      shell.projects.map((project) => ({
        id: project.id,
        title: project.title,
      })),
  }),
});

export const sameSettingsContext = (
  left: SettingsContext,
  right: SettingsContext
): boolean =>
  left.epoch === right.epoch &&
  left.hasClient === right.hasClient &&
  left.isMac === right.isMac &&
  Equal.equals(left.projects, right.projects);
