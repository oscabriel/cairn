import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  MonitoringIcon,
  requestForm,
  thingPage,
} from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";

import {
  BudgetMake,
  BudgetSettings,
  SETTINGS_READ,
} from "./budget-settings.tsx";
import { BudgetKind, BudgetRaise } from "./contract.ts";
import { messages } from "./messages.ts";
import { budgetsPlugin } from "./plugin.ts";
import { RaiseForm } from "./raise-form.tsx";
import { SpendButton } from "./spend-button.tsx";

export default defineFacet((_host, self) => {
  thingPage(self, BudgetKind, {
    title: messages.message("kindTitle"),
    icon: MonitoringIcon,
    views: [],
    configuration: true,
    make: { component: BudgetMake },
    settings: { component: BudgetSettings, read: SETTINGS_READ },
    hiddenLine: messages.message("hiddenLine"),
  });

  requestForm(self, BudgetRaise, RaiseForm, { icon: MonitoringIcon });

  composerPart(self, {
    slot: "footer",
    part: budgetsPlugin.id("spend"),
    component: SpendButton,
  });

  self.contribute(Translations, messages.translations);
});
