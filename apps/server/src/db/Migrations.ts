import type { MigrationRecord } from "./Database.ts";
import { Shell0001 } from "./migrations/0001Shell.ts";
import { Launches0002 } from "./migrations/0002Launches.ts";
import { Attachments0003 } from "./migrations/0003Attachments.ts";
import { Executor0004 } from "./migrations/0004Executor.ts";
import { Push0005 } from "./migrations/0005Push.ts";
import { ExecutorSignal0006 } from "./migrations/0006ExecutorSignal.ts";
import { OAuthCredentials0007 } from "./migrations/0007OAuthCredentials.ts";
import { ModelHealth0008 } from "./migrations/0008ModelHealth.ts";
import { Spend0009 } from "./migrations/0009Spend.ts";
import { Artifacts0010 } from "./migrations/0010Artifacts.ts";
import { Portals0011 } from "./migrations/0011Portals.ts";
import { ChildWorkspaces0012 } from "./migrations/0012ChildWorkspaces.ts";
import { ModelHealthReset0013 } from "./migrations/0013ModelHealthReset.ts";
import { CommandReceiptAge0014 } from "./migrations/0014CommandReceiptAge.ts";
import { ParkedRemoved0015 } from "./migrations/0015ParkedRemoved.ts";
import { RolesRetired0016 } from "./migrations/0016RolesRetired.ts";

export const migrations: MigrationRecord = {
  "0001_Shell": Shell0001,
  "0002_Launches": Launches0002,
  "0003_Attachments": Attachments0003,
  "0004_Executor": Executor0004,
  "0005_Push": Push0005,
  "0006_ExecutorSignal": ExecutorSignal0006,
  "0007_OAuthCredentials": OAuthCredentials0007,
  "0008_ModelHealth": ModelHealth0008,
  "0009_Spend": Spend0009,
  "0010_Artifacts": Artifacts0010,
  "0011_Portals": Portals0011,
  "0012_ChildWorkspaces": ChildWorkspaces0012,
  "0013_ModelHealthReset": ModelHealthReset0013,
  "0014_CommandReceiptAge": CommandReceiptAge0014,
  "0015_ParkedRemoved": ParkedRemoved0015,
  "0016_RolesRetired": RolesRetired0016,
};
