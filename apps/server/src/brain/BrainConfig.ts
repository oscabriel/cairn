import { Context, Layer, Option } from "effect";

export class BrainConfig extends Context.Service<
  BrainConfig,
  {
    readonly dataDir: string;
    readonly backupCopyDir: Option.Option<string>;
  }
>()("cairn/server/brain/BrainConfig") {
  static readonly layerFrom = (
    dataDir: string,
    backupCopyDir: Option.Option<string> = Option.none()
  ) => Layer.succeed(BrainConfig, BrainConfig.of({ dataDir, backupCopyDir }));
}
