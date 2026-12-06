import type { ThreadTone } from "@cairn/client-logic/ThreadState";

export type Tone =
  | "neutral"
  | "accent"
  | "working"
  | "waiting"
  | "failed"
  | "done";

export const TONES: ReadonlyArray<Tone> = [
  "neutral",
  "accent",
  "working",
  "waiting",
  "failed",
  "done",
];

export const TONE_TEXT: Readonly<Record<Tone, string>> = {
  neutral: "text-ink-2",
  accent: "text-accent-text",
  working: "text-tone-working",
  waiting: "text-tone-waiting",
  failed: "text-tone-failed",
  done: "text-tone-done",
};

export const TONE_WASH: Readonly<Record<Tone, string>> = {
  neutral: "bg-select-2",
  accent: "bg-accent-wash",
  working: "bg-tone-working-wash",
  waiting: "bg-tone-waiting-wash",
  failed: "bg-tone-failed-wash",
  done: "bg-tone-done-wash",
};

export const TONE_RULE: Readonly<Record<Tone, string>> = {
  neutral: "border-l-stroke-2",
  accent: "border-l-accent-fill",
  working: "border-l-tone-working",
  waiting: "border-l-tone-waiting",
  failed: "border-l-tone-failed",
  done: "border-l-tone-done",
};

export const TONE_FILL: Readonly<Record<Tone, string>> = {
  neutral: "bg-ink-3",
  accent: "bg-accent-fill",
  working: "bg-tone-working",
  waiting: "bg-tone-waiting",
  failed: "bg-tone-failed",
  done: "bg-tone-done",
};

const BY_THREAD_TONE: Readonly<Record<ThreadTone, Tone>> = {
  info: "working",
  muted: "neutral",
  attention: "waiting",
  question: "waiting",
  warning: "waiting",
  error: "failed",
  success: "done",
};

export const toneOfThreadTone = (tone: ThreadTone): Tone =>
  BY_THREAD_TONE[tone];
