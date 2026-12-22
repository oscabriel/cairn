import { schedulesPlugin } from "./plugin.ts";

export const messages = schedulesPlugin.messages({
  en: {
    kindTitle: "Schedule",
    tickRead: "See",
    tickEdit: "Change and run",
    view: "Schedule",
    prompt: "What to ask",
    promptPlaceholder: "Check for failing builds and fix what you can.",
    repeats: "Runs",
    every: "Every so often",
    daily: "At a time",
    once: "Once",
    minutes: "Minutes between runs",
    time: "Time",
    days: "Days",
    at: "When",
    on: "On",
    save: "Save",
    runNow: "Run now",
    badMinutes: "Enter a whole number of minutes, 1 or more.",
    badTime: "Enter a time as 09:30.",
    badDays: "Choose at least one day.",
    badAt: "Choose a time that has not passed.",
    badPrompt: "Say what to ask.",
    noDays: "Choose at least one day.",
    noZone: "That time zone is not known here.",
    past: "That time has passed.",
    everyMinutes: (count: number) =>
      count === 1 ? "Every minute" : `Every ${count} minutes`,
    everyHours: (count: number) =>
      count === 1 ? "Every hour" : `Every ${count} hours`,
    everyDay: (time: string, zone: string) => `Every day at ${time}, ${zone}`,
    onDays: (days: string, time: string, zone: string) =>
      `${days} at ${time}, ${zone}`,
    onceAt: (when: string) => `Once, ${when}`,
    next: "Next",
    last: "Last",
    notDue: "Not scheduled",
    sent: "Sent",
    skipped: "Skipped",
    missed: "Missed",
    failed: "Failed",
    lastRun: (how: string, when: string) => `${how}, ${when}`,
    placeNote:
      "In a session, each run is a message to that session. Anywhere else, each run starts a new session there.",
  },
});
