import { Effect, Layer } from "effect";

import { Codemode } from "../codemode/Codemode.ts";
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

      return HarnessExtensions.of({
        extensions: [
          { key: "codingTools", extension: coding.extension },
          { key: "approvalGate", extension: gate.extension },
          { key: "codemode", extension: codemode.extension },
          ...extra,
        ],
      });
    })
  );
