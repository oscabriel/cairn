import { eslintCompatPlugin } from "@oxlint/plugins";

import { noAmbientNondeterminismRule } from "./rules/no-ambient-nondeterminism.ts";
import { noBareEffectRunRule } from "./rules/no-bare-effect-run.ts";
import { noSilentErrorSwallowRule } from "./rules/no-silent-error-swallow.ts";

const automationPlugin = eslintCompatPlugin({
  meta: { name: "automation" },
  rules: {
    "no-ambient-nondeterminism": noAmbientNondeterminismRule,
    "no-bare-effect-run": noBareEffectRunRule,
    "no-silent-error-swallow": noSilentErrorSwallowRule,
  },
});

export default automationPlugin;
