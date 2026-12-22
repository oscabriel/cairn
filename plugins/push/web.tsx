import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BoltIcon } from "@earendil-works/pi-roam/v1/web";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";

import { DeviceSection } from "./device-section.tsx";
import { messages } from "./messages.ts";
import { pushPlugin } from "./plugin.ts";
import { WatchSession } from "./watching.tsx";

export default defineFacet((_host, self) => {
  preferenceSection(self, {
    name: "notifications",
    title: messages.message("title"),
    icon: BoltIcon,
    component: DeviceSection,
  });

  composerPart(self, {
    slot: "footer",
    part: pushPlugin.id("watching"),
    component: WatchSession,
  });

  self.contribute(Translations, messages.translations);
});
