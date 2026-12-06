import type { EnvTarget, HarnessOptions } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { Context, Layer } from "effect";

const PRIVATE_PREFIX = "CAIRN_";

export const threadProcessEnv = (
  source: Readonly<Record<string, string | undefined>>
) => {
  const env: { [name: string]: string } = {};

  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && !key.startsWith(PRIVATE_PREFIX)) {
      env[key] = value;
    }
  }

  return env;
};

const shellEnv = () => threadProcessEnv(process.env);

export class Arms extends Context.Service<
  Arms,
  {
    readonly env: NonNullable<HarnessOptions["env"]>;
    shellEnv(): Record<string, string>;
  }
>()("cairn/server/brain/Arms") {
  static readonly layer = Layer.sync(Arms, () => {
    const env = (target: EnvTarget) =>
      target.cwd === undefined
        ? undefined
        : new NodeExecutionEnv({ cwd: target.cwd, shellEnv: shellEnv() });

    return Arms.of({ env, shellEnv });
  });
}
