import { formatTime } from "@earendil-works/pi-roam/v1";

import { claudePlugin } from "./plugin.ts";

const WHEN: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

export const messages = claudePlugin.messages({
  en: {
    kindTitle: "Claude",
    tickAccount: "See the plan",
    signedIn: "Signed in",
    signedInPlan: (plan: string) => `Signed in, ${plan}`,
    signedOut: "Not signed in",
    limited: "Plan limit reached",
    signIn:
      "Run claude auth login on the computer that runs Pi, then check again.",
    noSignInHere: "Claude signs in on the computer that runs Pi, not here.",
    needsDevice:
      "Claude runs on the computer that runs Pi. Ask for access to This device first.",
    nothingToRefresh: "Claude's models come with this plugin.",
    plan: "Plan",
    planUnknown: "Unknown",
    used: (percent: number) => `${percent}% used`,
    usedUntil: (percent: number, at: number) =>
      `${percent}% used, resets ${formatTime(at, WHEN)}`,
    at: (at: number) => formatTime(at, WHEN),
    lastChecked: "Last checked",
    notChecked: "Not yet",
    check: "Check again",
  },
});
