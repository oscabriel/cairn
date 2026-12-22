import { pushPlugin } from "./plugin.ts";

export const messages = pushPlugin.messages({
  en: {
    title: "Notifications",
    onThisDevice: "Notify this device",
    note: "When a session you can write to needs an answer, finishes or fails, unless you have it open in front of you.",
    unsupported:
      "This browser cannot receive notifications here. On an iPhone, add Pi to the Home Screen and open it from there.",
    blocked:
      "Notifications are blocked for this site. Allow them in the browser's settings, then turn this on.",
    othersDevice:
      "This browser is signed up for someone else. Turn notifications off there first.",
    tooMany:
      "You have the most devices notifications can go to. Turn one off first.",
    failed: "The browser did not let this device sign up. Try again.",
  },
});
