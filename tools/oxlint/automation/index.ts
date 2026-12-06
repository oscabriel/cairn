import { eslintCompatPlugin } from "@oxlint/plugins";

import { noAmbientNondeterminismRule } from "./rules/no-ambient-nondeterminism.ts";
import { noBareEffectRunRule } from "./rules/no-bare-effect-run.ts";
import { noRawTestLimitRule } from "./rules/no-raw-test-limit.ts";
import { noSilentErrorSwallowRule } from "./rules/no-silent-error-swallow.ts";

const automationPlugin = eslintCompatPlugin({
  meta: { name: "automation" },
  rules: {
    "no-ambient-nondeterminism": noAmbientNondeterminismRule,
    "no-bare-effect-run": noBareEffectRunRule,
    "no-raw-test-limit": noRawTestLimitRule,
    "no-silent-error-swallow": noSilentErrorSwallowRule,
  },
});

export default automationPlugin;
