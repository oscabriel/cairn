import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CalendarMonthIcon, thingPage } from "@earendil-works/pi-roam/v1/web";

import { ScheduleKind } from "./contract.ts";
import { messages } from "./messages.ts";
import {
  ScheduleMake,
  ScheduleSettings,
  SETTINGS_READ,
} from "./schedule-settings.tsx";

export default defineFacet((_host, self) => {
  thingPage(self, ScheduleKind, {
    title: messages.message("kindTitle"),
    icon: CalendarMonthIcon,
    views: [],
    configuration: true,
    make: { component: ScheduleMake },
    settings: { component: ScheduleSettings, read: SETTINGS_READ },
  });

  self.contribute(Translations, messages.translations);
});
