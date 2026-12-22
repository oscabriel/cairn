import { permissionsPlugin } from "./plugin.ts";

export const messages = permissionsPlugin.messages({
  en: {
    kindTitle: "Permissions",
    tickRead: "See",
    tickEdit: "Change",
    mode: "Agents may",
    hiddenLine: "Full access: nothing asks here.",
    fullAccess: "Full access",
    fullAccessNote: "Agents run everything without asking.",
    autoAcceptEdits: "Auto-accept edits",
    autoAcceptEditsNote:
      "Agents read and edit freely. Commands, connected services and changes to Pi wait for your yes.",
    supervised: "Supervised",
    supervisedNote: "Agents read freely. Everything else waits for your yes.",
    readOnly: "Read only",
    readOnlyNote: "Agents read. Everything else is refused, and nothing asks.",
    changeMode: (mode: string) => `Permissions: ${mode}`,
    requestTitle: "Allow this?",
    inFolder: (folder: string) => `In ${folder}`,
    hidden: (count: number) =>
      count === 1 ? "1 more character" : `${count} more characters`,
    allow: "Allow",
    decline: "Decline",
    allowSession: "Allow for this session",
    failed: "That did not go through. Try again.",
    allowed: "Allowed",
    declined: "Declined",
  },
});
