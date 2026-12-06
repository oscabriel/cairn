import { DEFAULT_RUNTIME_MODE } from "@cairn/protocol/Policy";
import type { RuntimeMode } from "@cairn/protocol/Policy";

export type RuntimeModeIcon = "lock" | "pen-line" | "sparkles" | "lock-open";

export interface RuntimeModePresentation {
  readonly label: string;
  readonly description: string;
  readonly icon: RuntimeModeIcon;
  readonly isEnforced: boolean;
}

export const LATER_PHASE_NOTE = "Applies in a later phase";

export const runtimeModePresentation: Readonly<
  Record<RuntimeMode, RuntimeModePresentation>
> = {
  "approval-required": {
    label: "Supervised",
    description: "Ask before commands and file changes.",
    icon: "lock",
    isEnforced: true,
  },
  "auto-accept-edits": {
    label: "Auto-accept edits",
    description: "Auto-approve edits, ask before other actions.",
    icon: "pen-line",
    isEnforced: true,
  },
  auto: {
    label: "Auto",
    description:
      "Supported providers approve routine actions; others still ask.",
    icon: "sparkles",
    isEnforced: false,
  },
  "full-access": {
    label: "Full access",
    description: "Allow commands and edits without prompts.",
    icon: "lock-open",
    isEnforced: true,
  },
};

export const runtimeModeOptions: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

export const defaultRuntimeMode: RuntimeMode = DEFAULT_RUNTIME_MODE;
