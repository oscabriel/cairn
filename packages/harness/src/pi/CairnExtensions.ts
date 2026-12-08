import { Effect, Layer } from "effect";

import { Codemode } from "../codemode/Codemode.ts";
import { contextExtension } from "../context/ContextSections.ts";
import { providerPlaceExtension } from "../providers/ProviderPlace.ts";
import { ApprovalGate } from "../tools/ApprovalGate.ts";
import { CodingTools } from "../tools/CodingTools.ts";
import { HarnessExtensions } from "./ExtensionOrder.ts";
import type { OrderedExtension } from "./ExtensionOrder.ts";

export const cairnExtensions = (extra: ReadonlyArray<OrderedExtension> = []) =>
  Layer.effect(
    HarnessExtensions,
    Effect.gen(function* () {
      const coding = yield* CodingTools;
      const gate = yield* ApprovalGate;
      const codemode = yield* Codemode;
      const context = yield* contextExtension;
      const providerPlace = yield* providerPlaceExtension;

      return HarnessExtensions.of({
        extensions: [
          { key: "codingTools", extension: coding.extension },
          { key: "approvalGate", extension: gate.extension },
          { key: "codemode", extension: codemode.extension },
          { key: "context", extension: context },
          { key: "providerPlace", extension: providerPlace },
          ...extra,
        ],
      });
    })
  );
