import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { AutoAwesomeIcon, thingPage } from "@earendil-works/pi-roam/v1/web";

import { ClaudeProviderKind } from "./contract.ts";
import { messages } from "./messages.ts";
import {
  ClaudeSettings,
  ClaudeStatus,
  SETTINGS_READ,
  STATUS_READ,
} from "./settings.tsx";

export default defineFacet((_host, self) => {
  thingPage(self, ClaudeProviderKind, {
    title: messages.message("kindTitle"),
    icon: AutoAwesomeIcon,
    views: [],
    configuration: true,
    settings: { component: ClaudeSettings, read: SETTINGS_READ },
    status: { component: ClaudeStatus, read: STATUS_READ },
  });

  self.contribute(Translations, messages.translations);
});
