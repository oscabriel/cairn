import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  PolicyIcon,
  requestForm,
  thingPage,
} from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";

import { ApprovalForm } from "./approval-form.tsx";
import { PermissionsKind, ToolApproval } from "./contract.ts";
import { messages } from "./messages.ts";
import { ModeButton } from "./mode-button.tsx";
import { ModeMake, ModeSettings, SETTINGS_READ } from "./mode-settings.tsx";
import { permissionsPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
  thingPage(self, PermissionsKind, {
    title: messages.message("kindTitle"),
    icon: PolicyIcon,
    views: [],
    configuration: true,
    make: { component: ModeMake },
    settings: { component: ModeSettings, read: SETTINGS_READ },
    hiddenLine: messages.message("hiddenLine"),
  });

  requestForm(self, ToolApproval, ApprovalForm, { icon: PolicyIcon });

  composerPart(self, {
    slot: "footer",
    part: permissionsPlugin.id("mode"),
    component: ModeButton,
  });

  self.contribute(Translations, messages.translations);
});
