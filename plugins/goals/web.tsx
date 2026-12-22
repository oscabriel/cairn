import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  requestForm,
  TaskAltIcon,
  thingPage,
} from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";

import { AcceptForm } from "./accept-form.tsx";
import { GoalAccept, GoalsKind } from "./contract.ts";
import { GoalButton } from "./goal-button.tsx";
import { GoalsMake, GoalsSettings, SETTINGS_READ } from "./goals-settings.tsx";
import { messages } from "./messages.ts";
import { goalsPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
  thingPage(self, GoalsKind, {
    title: messages.message("kindTitle"),
    icon: TaskAltIcon,
    views: [],
    configuration: true,
    make: { component: GoalsMake },
    settings: { component: GoalsSettings, read: SETTINGS_READ },
    hiddenLine: messages.message("hiddenLine"),
  });

  requestForm(self, GoalAccept, AcceptForm, { icon: TaskAltIcon });

  composerPart(self, {
    slot: "footer",
    part: goalsPlugin.id("goal"),
    component: GoalButton,
  });

  self.contribute(Translations, messages.translations);
});
