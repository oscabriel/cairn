import { Effect, Layer } from "effect";

import { Codemode } from "../codemode/Codemode.ts";
import { contextExtension } from "../context/ContextSections.ts";
import { providerPlaceExtension } from "../providers/ProviderPlace.ts";
import { ApprovalGate } from "../tools/ApprovalGate.ts";
import { CodingTools } from "../tools/CodingTools.ts";
import { GoalTools } from "../tools/GoalTools.ts";
import { HtmlRenderTools } from "../tools/HtmlRenderTools.ts";
import { planToolsExtension } from "../tools/PlanTools.ts";
import { roleGateExtension } from "../tools/RoleGate.ts";
import { ScheduleTools } from "../tools/ScheduleTools.ts";
import { SecretTools } from "../tools/SecretTools.ts";
import { SubagentTools } from "../tools/SubagentTools.ts";
import { ThreadReadTools } from "../tools/ThreadReadTools.ts";
import { HarnessExtensions } from "./ExtensionOrder.ts";
import type { OrderedExtension } from "./ExtensionOrder.ts";

export const cairnExtensions = (extra: ReadonlyArray<OrderedExtension> = []) =>
  Layer.effect(
    HarnessExtensions,
    Effect.gen(function* () {
      const coding = yield* CodingTools;
      const htmlRender = yield* HtmlRenderTools;
      const subagents = yield* SubagentTools;
      const schedules = yield* ScheduleTools;
      const secrets = yield* SecretTools;
      const goals = yield* GoalTools;
      const threadReads = yield* ThreadReadTools;
      const gate = yield* ApprovalGate;
      const codemode = yield* Codemode;
      const context = yield* contextExtension;
      const providerPlace = yield* providerPlaceExtension;

      return HarnessExtensions.of({
        extensions: [
          { key: "codingTools", extension: coding.extension },
          { key: "htmlRender", extension: htmlRender.extension },
          { key: "subagentTools", extension: subagents.extension },
          { key: "scheduleTools", extension: schedules.extension },
          { key: "secretTools", extension: secrets.extension },
          { key: "goalTools", extension: goals.extension },
          { key: "planTools", extension: planToolsExtension },
          { key: "threadRead", extension: threadReads.extension },
          { key: "roleGate", extension: roleGateExtension },
          { key: "approvalGate", extension: gate.extension },
          { key: "codemode", extension: codemode.extension },
          { key: "context", extension: context },
          { key: "providerPlace", extension: providerPlace },
          ...extra,
        ],
      });
    })
  );
