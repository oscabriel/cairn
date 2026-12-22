import type { EpochMs, Static } from "@earendil-works/pi-roam/v1";

import type { Plan } from "./contract.ts";

export type PlanValue = Static<typeof Plan>;

export interface PlanDraft {
  readonly prompt: string;
  readonly kind: PlanValue["timing"]["kind"];
  readonly minutes: string;
  readonly time: string;
  readonly days: ReadonlyArray<number>;
  readonly timeZone: string;
  readonly at: string;
}

export type DraftProblem =
  | "badPrompt"
  | "badMinutes"
  | "badTime"
  | "badDays"
  | "badAt";

export type DraftResult =
  | { readonly kind: "ready"; readonly plan: PlanValue }
  | { readonly kind: "problem"; readonly problem: DraftProblem };

export const WORKDAYS: ReadonlyArray<number> = [1, 2, 3, 4, 5];

const HOUR_MS = 3_600_000;

const two = (value: number): string => String(value).padStart(2, "0");

const localText = (at: number): string => {
  const date = new Date(at);

  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
};

const localZone = (): string =>
  new Intl.DateTimeFormat().resolvedOptions().timeZone;

export const newDraft = (now: number): PlanDraft => ({
  prompt: "",
  kind: "daily",
  minutes: "60",
  time: "09:00",
  days: WORKDAYS,
  timeZone: localZone(),
  at: localText(now + HOUR_MS),
});

export const draftOf = (
  { prompt, timing }: PlanValue,
  now: number
): PlanDraft => {
  const start = { ...newDraft(now), prompt, kind: timing.kind };

  if (timing.kind === "every") {
    return { ...start, minutes: String(timing.minutes) };
  }

  return timing.kind === "daily"
    ? {
        ...start,
        time: timing.time,
        days: timing.days,
        timeZone: timing.timeZone,
      }
    : { ...start, at: localText(timing.at) };
};

const LOCAL_TIME =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})[ T](?<hour>\d{1,2}):(?<minute>\d{2})$/u;

const atOf = (text: string): number | undefined => {
  const found = LOCAL_TIME.exec(text.trim());

  if (found === null) {
    return undefined;
  }

  const [year = 0, month = 1, day = 1, hour = 0, minute = 0] = found
    .slice(1)
    .map(Number);

  const date = new Date(year, month - 1, day, hour, minute);

  return date.getMonth() === month - 1 && date.getDate() === day
    ? date.getTime()
    : undefined;
};

const timingOf = (
  draft: PlanDraft,
  now: number
): PlanValue["timing"] | DraftProblem => {
  if (draft.kind === "every") {
    const minutes = Number(draft.minutes);

    return Number.isInteger(minutes) && minutes >= 1 && minutes <= 527_040
      ? { kind: "every", minutes }
      : "badMinutes";
  }

  if (draft.kind === "once") {
    const at = atOf(draft.at);

    return at !== undefined && at > now
      ? { kind: "once", at: at as EpochMs }
      : "badAt";
  }

  const time = draft.time.trim().padStart(5, "0");

  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time)) {
    return "badTime";
  }

  return draft.days.length === 0
    ? "badDays"
    : {
        kind: "daily",
        time,
        days: draft.days.toSorted((one, other) => one - other),
        timeZone: draft.timeZone,
      };
};

export const planIn = (draft: PlanDraft, now: number): DraftResult => {
  if (draft.prompt.trim() === "") {
    return { kind: "problem", problem: "badPrompt" };
  }

  const timing = timingOf(draft, now);

  return typeof timing === "string"
    ? { kind: "problem", problem: timing }
    : { kind: "ready", plan: { prompt: draft.prompt.trim(), timing } };
};
